/**
 * Extract derived variable definitions from a svelte component's `<script>` block.
 *
 * Handles two declaration forms used in evidence projects:
 *
 *   1. Reactive statement (`$:`):
 *      $: periodFlag = inputs.period === 'monthly' ? '_m' : '_w';
 *      → { name: 'periodFlag', sources: ['inputs.period'], kind: 'derived' }
 *
 *   2. Plain variable declaration:
 *      let currentUserId = '';
 *      → { name: 'currentUserId', sources: [], kind: 'identity' }
 *
 * "kind" classification:
 *   - 'derived': the variable's value is computed from one or more inputs.* refs
 *   - 'identity': the variable is declared but has no inputs.* dependency in its
 *     initializer. These typically get their value from request-time auth context
 *     (e.g. currentUserId from an auth helper). The gateway must supply the
 *     value at runtime.
 *
 * Only top-level declarations are scanned — nested function bodies are ignored
 * (we care about component-scope reactive vars, not helper function locals).
 *
 * @param {any} astInstance - the `ast.instance` Script node from svelteParse()
 *   Expected shape: { type: 'Script', content: <ESTree Program> }
 * @returns {Array<{
 *   name: string,
 *   sources: string[],
 *   kind: 'derived' | 'identity',
 * }>}
 */
export function extractDerivedVariables(astInstance) {
    if (!astInstance || !astInstance.content || !astInstance.content.body) {
        return [];
    }
    const program = astInstance.content;
    const results = [];

    for (const stmt of program.body) {
        // Case 1: $: X = expr  (reactive statement)
        if (stmt.type === 'LabeledStatement' && stmt.label?.name === '$') {
            const expr = stmt.body?.expression;
            if (expr?.type === 'AssignmentExpression' && expr.left?.type === 'Identifier') {
                const name = expr.left.name;
                const sources = findInputsRefs(expr.right);
                results.push({ name, sources, kind: sources.length > 0 ? 'derived' : 'identity' });
            }
        }
        // Case 2: let X = expr  (plain declaration)
        else if (stmt.type === 'VariableDeclaration') {
            for (const decl of stmt.declarations || []) {
                if (decl.id?.type !== 'Identifier') continue;
                if (!decl.init) continue;
                const name = decl.id.name;
                const sources = findInputsRefs(decl.init);
                results.push({ name, sources, kind: sources.length > 0 ? 'derived' : 'identity' });
            }
        }
    }
    return results;
}

/**
 * Walk an ESTree expression node and collect all `inputs.X[.Y...]` member refs.
 * Pure function, no mutation.
 *
 * @param {any} node - ESTree node
 * @returns {string[]} - list of dotted paths, e.g. ['inputs.period']
 */
function findInputsRefs(node) {
    const refs = [];
    walk(node);
    return refs;

    function walk(n) {
        if (!n || typeof n !== 'object') return;
        if (n.type === 'MemberExpression') {
            const p = dottedPath(n);
            if (p && p.startsWith('inputs.')) refs.push(p);
            // Don't recurse into this MemberExpression's subpaths — we already
            // captured the full dotted path. Children would just yield
            // 'inputs' alone, which we don't want.
            return;
        }
        for (const k of Object.keys(n)) {
            const v = n[k];
            if (Array.isArray(v)) v.forEach(walk);
            else if (v && typeof v === 'object' && v.type) walk(v);
        }
    }
}

/**
 * Build a dotted-path string from a MemberExpression / Identifier chain.
 * Returns null if the chain can't be represented as a simple dotted path
 * (e.g. computed member access).
 *
 * @param {any} node
 * @returns {string | null}
 */
function dottedPath(node) {
    if (node.type === 'Identifier') return node.name;
    if (node.type === 'MemberExpression' && !node.computed) {
        const obj = dottedPath(node.object);
        const prop = node.property?.name;
        if (obj && prop) return `${obj}.${prop}`;
    }
    return null;
}
