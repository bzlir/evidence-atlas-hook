import { createRequire } from 'module';
import path from 'path';

import { parseDataBinding } from './components.mjs';

const require = createRequire(path.join(process.cwd(), 'package.json'));
const { walk } = require('svelte/compiler');

/**
 * Collect slicer options from ButtonGroup and static Dropdown components.
 * Dynamic Dropdowns (with data={query}) are skipped — their options come from
 * runtime query execution, not static declaration.
 *
 * @param {Array<{
 *   name: string,
 *   attrs: Record<string, any>,
 *   children: any[],
 * }>} components - output from extractComponents()
 * @returns {Record<string, Array<{
 *   value: string,
 *   label: string,
 *   default: boolean,
 * }>>}
 */
export function collectSlicerOptions(components) {
    const slicers = {};

    // ButtonGroup: collect ButtonGroupItem children
    for (const bg of components.filter((c) => c.name === 'ButtonGroup')) {
        const name = bg.attrs.name;
        if (!name) continue;
        if (!slicers[name]) slicers[name] = [];
        for (const child of bg.children) {
            walk(child, {
                enter(node) {
                    if (node.type !== 'InlineComponent' || node.name !== 'ButtonGroupItem')
                        return;
                    slicers[name].push(extractOptionFromAttrs(node));
                },
            });
        }
    }

    // Static Dropdown (no data={...}): collect DropdownOption children
    for (const dd of components.filter((c) => c.name === 'Dropdown')) {
        const name = dd.attrs.name;
        if (!name) continue;
        if (dd.attrs.data) continue; // dynamic, skip
        if (!slicers[name]) slicers[name] = [];
        for (const child of dd.children) {
            walk(child, {
                enter(node) {
                    if (node.type !== 'InlineComponent' || node.name !== 'DropdownOption')
                        return;
                    slicers[name].push(extractOptionFromAttrs(node));
                },
            });
        }
    }

    return slicers;
}

/**
 * Collect metadata about dynamic Dropdown components (those with data={query}).
 * Dynamic slicers' options come from runtime query execution, not static
 * declaration — so this returns binding metadata (which query to run, which
 * column to read), not a list of options.
 *
 * @param {Array<{
 *   name: string,
 *   attrs: Record<string, any>,
 *   children: any[],
 * }>} components - output from extractComponents()
 * @returns {Record<string, {
 *   bound_query: string,
 *   value_field: string | null,
 *   default_value: string | null,
 *   title: string | null,
 * }>}
 */
export function collectDynamicSlicers(components) {
    const dynamic = {};
    for (const dd of components.filter((c) => c.name === 'Dropdown')) {
        const name = dd.attrs.name;
        if (!name) continue;
        if (!dd.attrs.data) continue; // static — handled by collectSlicerOptions
        const { boundQuery } = parseDataBinding(dd.attrs.data);
        if (!boundQuery) continue;
        dynamic[name] = {
            bound_query: boundQuery,
            value_field: dd.attrs.value || null,
            default_value: dd.attrs.defaultValue || dd.attrs.default || null,
            title: dd.attrs.title || null,
        };
    }
    return dynamic;
}

/**
 * Merge two dynamic slicer metadata dicts (last declaration wins per name).
 * @param {Record<string, object>} target
 * @param {Record<string, object>} source
 * @returns {void} - mutates target in place
 */
export function mergeDynamicSlicers(target, source) {
    for (const [name, meta] of Object.entries(source)) {
        target[name] = meta;
    }
}

/**
 * Extract a single option from a ButtonGroupItem / DropdownOption node.
 * @param {any} node - svelte AST InlineComponent node
 * @returns {{ value: string, label: string, default: boolean }}
 */
function extractOptionFromAttrs(node) {
    const attrs = {};
    let isDefault = false;
    for (const attr of node.attributes || []) {
        if (attr.type === 'Attribute' || attr.type === 'Property') {
            // Defer to components.mjs attrValueToString via re-import to avoid circular dep;
            // but for ButtonGroupItem/DropdownOption the values are always simple strings.
            attrs[attr.name] = attrValueSimple(attr.value);
        }
        if (attr.name === 'default') isDefault = true;
    }
    return {
        value: attrs.value || '',
        label: attrs.valueLabel || '',
        default: isDefault,
    };
}

/**
 * Simple attribute value to string (handles Text nodes and bare strings).
 * For complex MustacheTag values, returns the type name as placeholder.
 * @param {any} value
 * @returns {string}
 */
function attrValueSimple(value) {
    if (value === null || value === undefined) return '';
    if (Array.isArray(value)) {
        return value
            .map((v) => {
                if (typeof v === 'string') return v;
                if (v.type === 'Text') return v.data;
                if (v.type === 'MustacheTag') return '${' + (v.expression?.name || v.expression?.type || '') + '}';
                return '';
            })
            .join('');
    }
    if (typeof value === 'string') return value;
    if (value.type === 'Text') return value.data;
    if (value.type === 'MustacheTag')
        return '${' + (value.expression?.name || value.expression?.type || '') + '}';
    return '';
}

/**
 * Merge two slicer option dicts, deduplicating by value.
 * @param {Record<string, Array<{ value: string }>>} target
 * @param {Record<string, Array<{ value: string }>>} source
 * @returns {void} - mutates target in place
 */
export function mergeSlicerOptions(target, source) {
    for (const [name, options] of Object.entries(source)) {
        if (!target[name]) target[name] = [];
        const seen = new Set(target[name].map((o) => o.value));
        for (const opt of options) {
            if (!seen.has(opt.value)) {
                target[name].push(opt);
                seen.add(opt.value);
            }
        }
    }
}
