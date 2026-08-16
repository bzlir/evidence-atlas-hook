import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';

/**
 * Scan sources/ directory for source queries (one .sql file per query).
 * Source queries are materialized to parquet by `evidence build` and read
 * directly by the gateway (no SQL execution needed at request time).
 *
 * Skips `connection.yaml` / `connection.options.yaml` (evidence datasource
 * config, not queries).
 *
 * @param {string} projectRoot
 * @returns {Promise<Array<{
 *   id: string,
 *   compiled_sql: string,
 *   input_sql: string,
 *   inline: false,
 *   source: true,
 *   datasource: string,
 * }>>}
 */
export async function collectSourceQueries(projectRoot) {
    const sourcesDir = path.join(projectRoot, 'sources');
    if (!fs.existsSync(sourcesDir)) return [];

    const queries = [];

    async function walkDir(dirPath, dsName) {
        const entries = await fsp.readdir(dirPath, { withFileTypes: true });
        for (const entry of entries) {
            const entryPath = path.join(dirPath, entry.name);
            if (entry.isDirectory()) {
                await walkDir(entryPath, `${dsName}/${entry.name}`);
            } else if (entry.name.endsWith('.sql')) {
                const id = entry.name.slice(0, -4);
                const content = await fsp.readFile(entryPath, 'utf8');
                queries.push({
                    id,
                    compiled_sql: content,
                    input_sql: content,
                    inline: false,
                    source: true,
                    datasource: dsName,
                });
            }
        }
    }

    const dsEntries = await fsp.readdir(sourcesDir, { withFileTypes: true });
    for (const entry of dsEntries) {
        if (entry.isDirectory()) {
            await walkDir(path.join(sourcesDir, entry.name), entry.name);
        }
    }
    return queries;
}

const PARQUET_PATH_RE = /^static\/data\/([^/]+)\/([^/]+)\/[0-9a-f]+\/([^/]+)\.parquet$/;

/**
 * Read build/data/manifest.json and build a table_name → parquet_path map.
 * Each parquet is keyed by:
 *   - bare table name (e.g. "orders")
 *   - schema-qualified form (e.g. "my_datasource.orders")
 *
 * Paths are relative to projectRoot (e.g. "build/data/<ds>/<table>/<hash>/<table>.parquet").
 * Manifest paths start with "static/" (evidence's static-asset convention);
 * the actual build output sits under "build/", so the prefix is rewritten.
 *
 * @param {string} projectRoot
 * @returns {Promise<Record<string, string>>}
 */
export async function collectParquetMapping(projectRoot) {
    const manifestPath = path.join(projectRoot, 'build', 'data', 'manifest.json');
    if (!fs.existsSync(manifestPath)) return {};

    const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
    const mapping = {};

    for (const [, files] of Object.entries(manifest.renderedFiles || {})) {
        for (const p of files) {
            const match = p.match(PARQUET_PATH_RE);
            if (!match) continue;
            const [, ds, tableName, fileName] = match;
            if (tableName !== fileName) continue;  // sanity: dir name == file name
            const relPath = p.replace(/^static\//, 'build/');
            mapping[tableName] = relPath;
            mapping[`${ds}.${tableName}`] = relPath;
        }
    }
    return mapping;
}
