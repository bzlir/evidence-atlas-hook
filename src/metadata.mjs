import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';

import { injectPartials, extractQueries, deduplicateQueries } from './extract/queries.mjs';
import {
    extractComponents,
    buildVizes,
    parseToSvelteAst,
} from './extract/components.mjs';
import { collectSlicerOptions, mergeSlicerOptions, collectDynamicSlicers, mergeDynamicSlicers } from './extract/params.mjs';
import { collectSourceQueries, collectParquetMapping } from './extract/sources.mjs';
import { extractDerivedVariables } from './extract/derived.mjs';

/**
 * Derive the SvelteKit route path from a relative .md file path.
 * @param {string} rel - e.g. "index.md" or "foo/bar.md"
 * @returns {string} - e.g. "/" or "/foo/bar"
 */
export function routeFromRelPath(rel) {
    let p = rel.replace(/\.md$/, '');
    p = p.replace(/\/?\+page$/, '');
    p = p.replace(/\/?index$/, '');
    return '/' + p.split('/').filter(Boolean).join('/');
}

/**
 * Collect full atlas metadata from an evidence project.
 * @param {string} projectRoot - absolute path to evidence project root
 * @returns {Promise<{
 *   queries: Record<string, object>,
 *   vizes: Array<object>,
 *   slicerOptions: Record<string, Array<object>>,
 *   dynamicSlicerOptions: Record<string, object>,
 *   sourceQueries: Array<object>,
 *   parquetMapping: Record<string, string>,
 *   derivedVariables: Array<{ name: string, sources: string[], kind: 'derived' | 'identity' }>,
 *   pages: Array<{ route: string, partial: string }>,
 *   errors: Array<{ file: string, error: string }>,
 * }>}
 */
export async function collectMetadata(projectRoot) {
    const queries = {};
    const vizes = [];
    const slicerOptions = {};
    const dynamicSlicerOptions = {};
    const derivedVariables = [];
    const pages = [];
    const errors = [];

    const pagesDir = path.join(projectRoot, 'pages');

    // Source queries + parquet mapping come from the build output, not pages/.
    // collectSourceQueries scans sources/ for .sql files; collectParquetMapping
    // reads build/data/manifest.json (the evidence build artifact).
    const sourceQueries = await collectSourceQueries(projectRoot);
    const parquetMapping = await collectParquetMapping(projectRoot);

    if (!fs.existsSync(pagesDir)) {
        return { queries, vizes, slicerOptions, dynamicSlicerOptions, sourceQueries, parquetMapping, derivedVariables, pages, errors };
    }

    async function processMdFile(mdPath, relPath) {
        const content = await fsp.readFile(mdPath, 'utf8');
        const injected = injectPartials(content);

        // Extract queries (deduplicated, project-wide)
        const queriesHere = extractQueries(injected);
        Object.assign(queries, deduplicateQueries([...Object.values(queries), ...queriesHere]));

        // Parse to svelte AST and extract components
        const filename = path.basename(mdPath);
        const { ast, error } = await parseToSvelteAst(injected, filename);
        if (error) {
            errors.push({ file: relPath, error });
            return;
        }
        if (!ast) {
            errors.push({ file: relPath, error: 'AST is null' });
            return;
        }

        const components = extractComponents(ast.html);
        const route = routeFromRelPath(relPath);

        vizes.push(...buildVizes(components, route, relPath));
        mergeSlicerOptions(slicerOptions, collectSlicerOptions(components));
        mergeDynamicSlicers(dynamicSlicerOptions, collectDynamicSlicers(components));
        // Extract derived variable definitions from the svelte <script> block.
        // ast.instance is the Script node; its .content is an ESTree Program.
        derivedVariables.push(...extractDerivedVariables(ast.instance));
        pages.push({ route, partial: relPath });
    }

    async function walkDir(dir, rel = '') {
        const entries = await fsp.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
            const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
            const entryPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                await walkDir(entryPath, entryRel);
            } else if (entry.name.endsWith('.md')) {
                await processMdFile(entryPath, entryRel);
            }
        }
    }

    await walkDir(pagesDir);
    return { queries, vizes, slicerOptions, dynamicSlicerOptions, sourceQueries, parquetMapping, derivedVariables, pages, errors };
}

/**
 * Write metadata JSON to the standard output path.
 * @param {string} projectRoot
 * @param {object} metadata
 * @returns {Promise<string>} - the output file path
 */
export async function writeMetadata(projectRoot, metadata) {
    const outDir = path.join(projectRoot, 'build', 'api');
    await fsp.mkdir(outDir, { recursive: true });
    const outPath = path.join(outDir, 'atlas-metadata.json');
    await fsp.writeFile(outPath, JSON.stringify(metadata, null, 2) + '\n', 'utf8');
    return outPath;
}
