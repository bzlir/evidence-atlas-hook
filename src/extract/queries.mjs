import { createRequire } from 'module';
import path from 'path';

// Resolve peer dependencies from the consumer project's node_modules
const require = createRequire(path.join(process.cwd(), 'package.json'));
const preprocess = require('@evidence-dev/preprocess');

/**
 * Inject partials into markdown content using evidence's preprocessor.
 * @param {string} content
 * @returns {string}
 */
export function injectPartials(content) {
    return preprocess.injectPartials(content);
}

/**
 * Extract queries from markdown content using evidence's extractQueries.
 * Returns an array of CompiledQuery objects with normalized field names.
 * @param {string} content (partial-injected)
 * @returns {Array<{
 *   id: string,
 *   compiled_sql: string,
 *   input_sql: string,
 *   inline: boolean,
 *   compiled: boolean,
 *   compile_error: string | null,
 * }>}
 */
export function extractQueries(content) {
    const raw = preprocess.extractQueries(content);
    return raw.map((q) => ({
        id: q.id,
        compiled_sql: q.compiledQueryString,
        input_sql: q.inputQueryString,
        inline: q.inline,
        compiled: q.compiled,
        compile_error: q.compileError || null,
    }));
}

/**
 * Deduplicate queries by id (first wins).
 * @param {Array<{ id: string }>} queries
 * @returns {Record<string, { id: string }>}
 */
export function deduplicateQueries(queries) {
    const out = {};
    for (const q of queries) {
        if (!out[q.id]) out[q.id] = q;
    }
    return out;
}
