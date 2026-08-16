import { createRequire } from 'module';
import path from 'path';

const require = createRequire(path.join(process.cwd(), 'package.json'));
const { parse: svelteParse, walk } = require('svelte/compiler');
const { mdsvex } = require('mdsvex');

const MDSVEX_PROCESSOR = mdsvex({ extensions: ['.md'] });

/**
 * Set of evidence component names that are considered "viz" (data-visual) components.
 * These bind to a query via data={query_name} and represent a visualization.
 */
export const VIZ_COMPONENTS = new Set([
    'Value',
    'TrendValue',
    'BarChart',
    'LineChart',
    'AreaChart',
    'PieChart',
    'DataTable',
    'ScatterPlot',
    'Heatmap',
    'ECharts',
    'Sparkline',
]);

/**
 * Recursively convert a svelte AST expression node to a readable string.
 * Handles Identifier, MemberExpression, Literal, ArrayExpression, etc.
 * @param {any} expr
 * @returns {string}
 */
export function exprToString(expr) {
    if (!expr) return '';
    if (typeof expr === 'string') return expr;
    if (expr.type === 'Identifier') return expr.name;
    if (expr.type === 'MemberExpression') {
        const obj = exprToString(expr.object);
        const prop = expr.computed
            ? `[${exprToString(expr.property)}]`
            : `.${exprToString(expr.property)}`;
        return obj + prop;
    }
    if (expr.type === 'Literal') return JSON.stringify(expr.value);
    if (expr.type === 'ArrayExpression')
        return '[' + (expr.elements || []).map(exprToString).join(',') + ']';
    if (expr.type === 'ObjectExpression') return '{...}';
    if (expr.type === 'CallExpression')
        return (
            exprToString(expr.callee) +
            '(' +
            (expr.arguments || []).map(exprToString).join(',') +
            ')'
        );
    if (expr.type === 'ArrowFunctionExpression')
        return (
            '(' +
            (expr.params || []).map(exprToString).join(',') +
            ') => ' +
            exprToString(expr.body)
        );
    if (expr.type === 'BinaryExpression')
        return exprToString(expr.left) + expr.operator + exprToString(expr.right);
    if (expr.type === 'ConditionalExpression')
        return (
            exprToString(expr.test) +
            '?' +
            exprToString(expr.consequent) +
            ':' +
            exprToString(expr.alternate)
        );
    if (expr.type === 'LogicalExpression')
        return exprToString(expr.left) + expr.operator + exprToString(expr.right);
    if (expr.type === 'TemplateLiteral')
        return '`' + (expr.quarks || []).map((q) => exprToString(q)).join('') + '`';
    return expr.type || '';
}

/**
 * Convert a svelte AST attribute value (which may be an array of Text/MustacheTag)
 * to a string. MustacheTag expressions are rendered as ${exprString}.
 * @param {any} value
 * @returns {string}
 */
export function attrValueToString(value) {
    if (value === null || value === undefined) return '';
    if (Array.isArray(value)) {
        return value
            .map((v) => {
                if (typeof v === 'string') return v;
                if (v.type === 'Text') return v.data;
                if (v.type === 'MustacheTag')
                    return '${' + exprToString(v.expression) + '}';
                return v.type || '';
            })
            .join('');
    }
    if (typeof value === 'string') return value;
    if (value.type === 'Text') return value.data;
    if (value.type === 'MustacheTag')
        return '${' + exprToString(value.expression) + '}';
    return value.type || '';
}

/**
 * Walk the svelte AST and collect all InlineComponent nodes with their attributes.
 * @param {any} astHtml - the ast.html node from svelteParse()
 * @returns {Array<{
 *   name: string,
 *   attrs: Record<string, any>,
 *   children: any[],
 * }>}
 */
export function extractComponents(astHtml) {
    const components = [];
    walk(astHtml, {
        enter(node) {
            if (node.type !== 'InlineComponent') return;
            const attrs = {};
            let hasDefault = false;
            for (const attr of node.attributes || []) {
                if (attr.type === 'Attribute' || attr.type === 'Property') {
                    attrs[attr.name] = attrValueToString(attr.value);
                }
                if (attr.name === 'default') hasDefault = true;
            }
            if (hasDefault) attrs.default = true;
            components.push({
                name: node.name,
                attrs,
                children: node.children || [],
            });
        },
    });
    return components;
}

/**
 * Parse the data attribute to extract the bound query name.
 * Handles both data={query} and data={query.where(`...`)} forms.
 * @param {string} dataAttr
 * @returns {{ boundQuery: string, whereTemplate: string | null }}
 */
export function parseDataBinding(dataAttr) {
    if (!dataAttr) return { boundQuery: '', whereTemplate: null };
    const whereMatch = dataAttr.match(/^\$\{([^}]+)\.where\(`([^`]*)`\)\}$/);
    if (whereMatch) {
        return {
            boundQuery: whereMatch[1],
            whereTemplate: whereMatch[2],
        };
    }
    const baseMatch = dataAttr.match(/^\$\{([^}]+)\}/);
    if (baseMatch) {
        return { boundQuery: baseMatch[1].split('.')[0], whereTemplate: null };
    }
    return { boundQuery: dataAttr, whereTemplate: null };
}

/**
 * Filter components to only viz components, and build viz metadata entries.
 * @param {Array<{ name: string, attrs: Record<string, any> }>} components
 * @param {string} route
 * @param {string} partial
 * @returns {Array<{
 *   component_type: string,
 *   bound_query: string,
 *   where_template: string | null,
 *   attrs: Record<string, any>,
 *   page: string,
 *   partial: string,
 *   ordinal: number,
 * }>}
 */
export function buildVizes(components, route, partial) {
    const vizes = [];
    let ordinal = 0;
    for (const c of components) {
        if (!VIZ_COMPONENTS.has(c.name)) continue;
        ordinal += 1;
        const { boundQuery, whereTemplate } = parseDataBinding(c.attrs.data || '');
        vizes.push({
            component_type: c.name,
            bound_query: boundQuery,
            where_template: whereTemplate,
            attrs: c.attrs,
            page: route,
            partial,
            ordinal,
        });
    }
    return vizes;
}

/**
 * Convert markdown to svelte-compatible code via mdsvex, then parse to svelte AST.
 * @param {string} markdownContent (should be partial-injected already)
 * @param {string} filename
 * @returns {Promise<{ ast: any | null, error: string | null }>}
 */
export async function parseToSvelteAst(markdownContent, filename) {
    let svelteCode = '';
    try {
        const result = await MDSVEX_PROCESSOR.markup({
            content: markdownContent,
            filename,
        });
        svelteCode = result.code || '';
    } catch (err) {
        return { ast: null, error: `mdsvex failed: ${err.message}` };
    }
    try {
        const ast = svelteParse(svelteCode);
        return { ast, error: null };
    } catch (err) {
        return { ast: null, error: `svelte parse failed: ${err.message}` };
    }
}
