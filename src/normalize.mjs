import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';

import { readPackageJson } from './package-json.mjs';

const PLACEHOLDER_RE = /\$\{([^}]+)\}/g;
const INPUTS_PREFIX = 'inputs.';

/**
 * Extract runtime placeholders from compiled SQL.
 * Filters out query references (placeholders that match a known query name).
 *
 * @param {string} compiledSql
 * @param {Record<string, { id: string }>} queriesDict
 * @returns {Array<{ raw: string, name: string }>}
 */
export function extractRuntimePlaceholders(compiledSql, queriesDict) {
    const matches = [];
    let m;
    const re = new RegExp(PLACEHOLDER_RE);
    while ((m = re.exec(compiledSql)) !== null) {
        const raw = m[0];
        const name = m[1].trim();
        // Skip if this is a query reference (name is a known query id)
        if (queriesDict[name]) continue;
        // Skip query reference with .where() suffix
        const baseName = name.split('.')[0];
        if (queriesDict[baseName]) continue;
        matches.push({ raw, name });
    }
    return matches;
}

/**
 * Classify a placeholder into a param type.
 *
 * Classification is data-driven, based on the extracted derivedVariables:
 *   - placeholder matches a derived var with inputs.* sources → 'derived'
 *   - placeholder matches a derived var with NO inputs.* sources → 'identity'
 *     (typically gets its value from request-time auth context)
 *   - placeholder is inputs.X and X is a known slicer → 'enum'
 *   - placeholder is inputs.X.value and X is not a known static slicer → 'dynamic_enum'
 *     (options come from running a bound query at runtime)
 *
 * @param {string} placeholderName — e.g. "inputs.period", "periodFlag", "currentUserId"
 * @param {Record<string, Array>} slicerOptions
 * @param {Array<{ name: string, sources: string[], kind: 'derived' | 'identity' }>} derivedVariables
 * @returns {{ type: string, slicerName: string | null }}
 */
export function classifyPlaceholder(placeholderName, slicerOptions, derivedVariables = []) {
    // Strip "inputs." prefix for slicer lookup
    let slicerName = null;
    if (placeholderName.startsWith(INPUTS_PREFIX)) {
        // inputs.period → period
        // inputs.region.value → region
        const rest = placeholderName.slice(INPUTS_PREFIX.length);
        slicerName = rest.split('.')[0];
    } else {
        // periodFlag, currentUserId, etc. — bare svelte variable name
        slicerName = placeholderName;
    }

    // Check if it's a known slicer (enum with static options)
    if (slicerOptions[slicerName]) {
        return { type: 'enum', slicerName };
    }

    // Check derived variables extracted from svelte <script>
    const derivedVar = derivedVariables.find((v) => v.name === placeholderName);
    if (derivedVar) {
        // Slicer name should be null for derived/identity — these are not slicers
        return { type: derivedVar.kind, slicerName: null };
    }

    // inputs.xxx.value but not in slicerOptions and not a derived var
    // → likely a dynamic dropdown (options from runtime query)
    if (placeholderName.startsWith(INPUTS_PREFIX)) {
        return { type: 'dynamic_enum', slicerName };
    }

    return { type: 'unknown', slicerName: null };
}

/**
 * Build a param object from a runtime placeholder.
 * Pure function — caller is responsible for adding to paramMap / params.
 *
 * @param {{ raw: string, name: string }} ph
 * @param {string} type — from classifyPlaceholder
 * @param {string | null} slicerName — from classifyPlaceholder
 * @param {object} raw — full raw metadata (for slicerOptions / dynamicSlicerOptions lookup)
 * @param {string} projectId
 * @returns {object} param entity
 */
function buildParam(ph, type, slicerName, raw, projectId) {
    const dynMeta = type === 'dynamic_enum'
        ? (raw.dynamicSlicerOptions || {})[slicerName]
        : null;
    const param = {
        id: slicerName || ph.name,
        name: ph.name,
        type,
        options: type === 'enum' ? raw.slicerOptions[slicerName] : [],
        bound_query: dynMeta?.bound_query || null,
        value_field: dynMeta?.value_field || null,
        default_value: dynMeta?.default_value || null,
        title: dynMeta?.title || null,
        required: false,
        default: null,
        project_id: projectId,
    };

    // Set default from options
    if (type === 'enum' && param.options) {
        const defaultOpt = param.options.find((o) => o.default);
        param.default = defaultOpt ? defaultOpt.value : (param.options[0]?.value || null);
    } else if (type === 'dynamic_enum' && dynMeta?.default_value) {
        param.default = dynMeta.default_value;
    } else if (type === 'derived') {
        param.default = '';
    }
    // identity: no build-time default — value must be supplied at runtime
    // (e.g. currentUserId from request auth context)

    // required = true only when no default value available
    param.required = param.default === null;
    return param;
}

/**
 * Generate a stable ID for a viz.
 * Format: {partial_stem}-{component_type}-{ordinal}
 * On conflict, prefix with page route stem.
 *
 * @param {Array<{ id: string }>} existingIds
 */
function generateVizId(partial, componentType, ordinal, pageRoute, existingIds) {
    const partialStem = partial
        .replace(/\.md$/, '')
        .replace(/\//g, '_');
    const typeAbbrev = componentType.toLowerCase();
    const baseId = `${partialStem}-${typeAbbrev}-${ordinal}`;
    if (!existingIds.includes(baseId)) {
        existingIds.push(baseId);
        return baseId;
    }
    // Conflict: add page prefix
    const pageStem = pageRoute.replace(/^\//, '').replace(/\//g, '_') || 'root';
    const prefixedId = `${pageStem}-${baseId}`;
    if (!existingIds.includes(prefixedId)) {
        existingIds.push(prefixedId);
        return prefixedId;
    }
    // Still conflict: add index
    let idx = 2;
    while (existingIds.includes(`${prefixedId}-${idx}`)) idx++;
    const finalId = `${prefixedId}-${idx}`;
    existingIds.push(finalId);
    return finalId;
}

/**
 * Normalize raw atlas metadata into entities + relations graph structure.
 *
 * @param {object} raw — output of collectMetadata()
 * @param {string} projectRoot — absolute path to evidence project
 * @returns {Promise<{
 *   entities: {
 *     projects: object[],
 *     pages: object[],
 *     datasets: object[],
 *     queries: object[],
 *     params: object[],
 *   },
 *   relations: object[],
 * }>}
 */
export async function normalizeMetadata(raw, projectRoot) {
    const pkg = readPackageJson(projectRoot);
    const projectId = pkg.name || path.basename(projectRoot);

    // --- Build entities ---

    // Project
    const project = {
        id: projectId,
        name: pkg.name || projectId,
        path: projectRoot,
    };

    // Pages
    const pages = raw.pages.map((p) => ({
        id: `${projectId}:${p.route}`,
        route: p.route,
        project_id: projectId,
    }));

    // Page queries — extracted from pages/*.md
    const pageQueries = Object.values(raw.queries).map((q) => ({
        id: q.id,
        compiled_sql: q.compiled_sql,
        input_sql: q.input_sql,
        inline: q.inline,
        compiled: q.compiled,
        compile_error: q.compile_error,
        source: false,
        execution_target: 'duckdb',
        parquet_path: null,
        parquet_dependencies: [],
        project_id: projectId,
    }));

    // Source queries — materialized to parquet by `evidence build`
    const parquetMapping = raw.parquetMapping || {};
    const sourceQueries = (raw.sourceQueries || []).map((q) => ({
        id: q.id,
        compiled_sql: q.compiled_sql,
        input_sql: q.input_sql,
        inline: false,
        compiled: true,
        compile_error: null,
        source: true,
        execution_target: 'parquet',
        datasource: q.datasource,
        parquet_path: parquetMapping[q.id] || null,
        parquet_dependencies: [],
        project_id: projectId,
    }));

    // Build a set of parquet-backed table names for SQL ref resolution
    const parquetTableSet = new Set(Object.keys(parquetMapping).filter(
        (k) => !k.includes('.'),  // bare names only — qualified names are alternates
    ));

    // Resolve parquet_dependencies for page queries by parsing SQL FROM/JOIN refs
    const SCHEMA_REF_RE = /(?:FROM|JOIN)\s+(\w+)\.(\w+)/gi;
    for (const q of pageQueries) {
        const deps = new Set();
        let m;
        const re = new RegExp(SCHEMA_REF_RE);
        while ((m = re.exec(q.compiled_sql || '')) !== null) {
            const [, schema, table] = m;
            if (parquetTableSet.has(table)) {
                deps.add(table);
            }
        }
        q.parquet_dependencies = [...deps];
    }

    const queries = [...sourceQueries, ...pageQueries];
    const queriesDict = Object.fromEntries(queries.map((q) => [q.id, q]));

    // Datasets (vizes) + Params
    const datasets = [];
    const params = [];
    const paramMap = new Map(); // param name → param object (dedup)
    const usedVizIds = [];

    for (const viz of raw.vizes) {
        const vizId = generateVizId(
            viz.partial,
            viz.component_type,
            viz.ordinal,
            viz.page,
            usedVizIds,
        );

        const pageId = `${projectId}:${viz.page}`;

        datasets.push({
            id: vizId,
            component_type: viz.component_type,
            bound_query: viz.bound_query,
            where_template: viz.where_template,
            page_id: pageId,
            partial: viz.partial,
            ordinal: viz.ordinal,
            attrs: viz.attrs,
            project_id: projectId,
            resolvable: viz.bound_query in queriesDict,
        });

        // Extract params from the bound query's compiled_sql
        const boundQuery = queriesDict[viz.bound_query];
        if (boundQuery) {
            const placeholders = extractRuntimePlaceholders(
                boundQuery.compiled_sql,
                queriesDict,
            );
            for (const ph of placeholders) {
                const { type, slicerName } = classifyPlaceholder(ph.name, raw.slicerOptions, raw.derivedVariables);
                const paramId = slicerName || ph.name;

                if (!paramMap.has(paramId)) {
                    const param = buildParam(ph, type, slicerName, raw, projectId);
                    paramMap.set(paramId, param);
                    params.push(param);
                }

                // Relation: dataset --REQUIRES_PARAM--> param
                // (dedup: only one relation per dataset-param pair)
            }
        }
    }

    // --- Build relations ---

    const relations = [];

    // Project --HAS_PAGE--> Page
    for (const page of pages) {
        relations.push({ from: projectId, to: page.id, type: 'HAS_PAGE' });
    }

    // Page --HAS_DATASET--> Dataset
    for (const ds of datasets) {
        relations.push({ from: ds.page_id, to: ds.id, type: 'HAS_DATASET' });
    }

    // Dataset --BINDS_QUERY--> Query
    for (const ds of datasets) {
        if (ds.resolvable) {
            relations.push({ from: ds.id, to: ds.bound_query, type: 'BINDS_QUERY' });
        }
    }

    // Dataset --REQUIRES_PARAM--> Param (dedup per dataset)
    const datasetParamPairs = new Set();
    for (const viz of raw.vizes) {
        const boundQuery = queriesDict[viz.bound_query];
        if (!boundQuery) continue;

        // Regenerate vizId to match datasets
        const vizId = datasets.find(
            (d) => d.partial === viz.partial && d.ordinal === viz.ordinal && d.component_type === viz.component_type,
        )?.id;
        if (!vizId) continue;

        const placeholders = extractRuntimePlaceholders(boundQuery.compiled_sql, queriesDict);
        for (const ph of placeholders) {
            const { slicerName } = classifyPlaceholder(ph.name, raw.slicerOptions, raw.derivedVariables);
            const paramId = slicerName || ph.name;
            const pairKey = `${vizId}:${paramId}`;
            if (!datasetParamPairs.has(pairKey)) {
                datasetParamPairs.add(pairKey);
                relations.push({ from: vizId, to: paramId, type: 'REQUIRES_PARAM' });
            }
        }
    }

    // Query --REQUIRES_PARAM--> Param (queries' own placeholder dependencies)
    // Captures params the query's SQL needs to execute — distinct from dataset-level
    // REQUIRES_PARAM (which captures params the bound query's SQL needs to render).
    // This is what closes the chain for queries NOT bound to any dataset
    // (e.g. dynamic slicer bound queries like region_query → currentUserId).
    const queryParamPairs = new Set();
    for (const q of queries) {
        const placeholders = extractRuntimePlaceholders(q.compiled_sql, queriesDict);
        for (const ph of placeholders) {
            const { type, slicerName } = classifyPlaceholder(ph.name, raw.slicerOptions, raw.derivedVariables);
            const paramId = slicerName || ph.name;
            // Ensure param entity exists — may be referenced only by a query
            // (not by any dataset's bound query), e.g. currentUserId via region_query.
            if (!paramMap.has(paramId)) {
                const param = buildParam(ph, type, slicerName, raw, projectId);
                paramMap.set(paramId, param);
                params.push(param);
            }
            const pairKey = `${q.id}:${paramId}`;
            if (queryParamPairs.has(pairKey)) continue;
            queryParamPairs.add(pairKey);
            relations.push({ from: q.id, to: paramId, type: 'REQUIRES_PARAM' });
        }
    }

    // Query --REFERENCES_QUERY--> Query
    for (const q of queries) {
        const refs = (q.input_sql.match(/\$\{([^}]+)\}/g) || []).map((r) =>
            r.slice(2, -1).trim(),
        );
        for (const ref of refs) {
            if (queriesDict[ref]) {
                relations.push({ from: q.id, to: ref, type: 'REFERENCES_QUERY' });
            }
        }
    }

    // Page query --DEPENDS_ON_SOURCE--> Source query (parquet-backed table deps)
    // Derived from SQL FROM/JOIN schema.table refs that match parquet table names.
    // Lets gateway traverse "page query → which source parquets to attach" without
    // re-parsing SQL.
    for (const q of pageQueries) {
        for (const table of q.parquet_dependencies) {
            const sourceQ = queriesDict[table];
            if (sourceQ && sourceQ.source) {
                relations.push({ from: q.id, to: table, type: 'DEPENDS_ON_SOURCE' });
            }
        }
    }

    // Param --RESOLVED_BY--> Param (derived params)
    // For each derived variable extracted from svelte <script>, link it to
    // each of its inputs.* sources. e.g. periodFlag → inputs.period.
    // Driven entirely by extractDerivedVariables() output — no hardcoded names.
    const paramByName = new Map(params.map((p) => [p.name, p]));
    for (const dv of raw.derivedVariables || []) {
        const derivedParam = paramByName.get(dv.name);
        if (!derivedParam) continue;
        for (const source of dv.sources) {
            const sourceParam = paramByName.get(source);
            if (sourceParam) {
                relations.push({
                    from: derivedParam.id,
                    to: sourceParam.id,
                    type: 'RESOLVED_BY',
                });
            }
        }
    }

    // Param --OPTIONS_FROM_QUERY--> Query (dynamic_enum params)
    // Closes the loop on data access: a dynamic param's options come from
    // running its bound_query, whose parquet path lives in build/data/manifest.json
    for (const param of params) {
        if (param.type === 'dynamic_enum' && param.bound_query) {
            relations.push({
                from: param.id,
                to: param.bound_query,
                type: 'OPTIONS_FROM_QUERY',
            });
        }
    }

    return {
        entities: {
            projects: [project],
            pages,
            datasets,
            queries,
            params,
        },
        relations,
    };
}

/**
 * Write normalized metadata to the standard output path.
 * @param {string} projectRoot
 * @param {object} normalized
 * @returns {Promise<string>}
 */
export async function writeNormalizedMetadata(projectRoot, normalized) {
    const outDir = path.join(projectRoot, 'build', 'api');
    await fsp.mkdir(outDir, { recursive: true });
    const outPath = path.join(outDir, 'atlas-normalized.json');
    await fsp.writeFile(outPath, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
    return outPath;
}
