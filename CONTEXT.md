# @evidence-atlas/hook

Build-time metadata extraction hook for Evidence BI projects, consumed by the evidence-atlas gateway. Runs after `evidence build` and emits `build/api/atlas-metadata.json`.

## Language

### Versions & Compatibility

**Evidence Umbrella**:
The `@evidence-dev/evidence` npm package — what users install. Its version (e.g. 40.1.8) is the canonical "evidence version" and pins exact versions of every internal package, so it fully determines the peers the hook runs against.
_Avoid_: evidence-dev version, template version, evidence version (ambiguous)

**Supported Range**:
The set of Evidence Umbrella versions the hook promises to work against: `>= 39`. Outside this range the hook refuses to start rather than attempt graceful degradation.
_Avoid_: supported versions, compatible versions

**Peer Trio**:
The three peer packages the hook calls directly: `@evidence-dev/preprocess`, `svelte/compiler`, and `mdsvex`. Declared in `peerDependencies`; versions are fixed by the Evidence Umbrella, so they move in lockstep with it.
_Avoid_: peer dependencies (too generic), dependencies

### Metadata Model

**Atlas Metadata**:
The JSON artifact written to `build/api/atlas-metadata.json`. Contains `queries`, `vizes`, `slicerOptions`, `pages`, and `errors`. The gateway reads only this file — it never calls node modules or parses evidence source itself.
_Avoid_: metadata, atlas output, scan result

**Query**:
A named SQL block extracted from an evidence markdown page — inline (a ` ```sql query_name` code fence) or external (referenced in frontmatter and loaded from `queries/*.sql`). Has a compiled form (`compiled_sql`, with `${ref}` references resolved) and an input form (`input_sql`, as written).
_Avoid_: sql block, evidence query, compiled query

**Viz**:
A svelte `InlineComponent` whose name is in the `VIZ_COMPONENTS` set (Value, TrendValue, BarChart, LineChart, AreaChart, PieChart, DataTable, ScatterPlot, Heatmap, ECharts, Sparkline) and which binds to a Query via `data={...}`.
_Avoid_: chart, visualization, component

**Bound Query**:
The Query name a Viz references through its `data` attribute. May be plain (`data={q}`) or filtered (`data={q.where(\`...\`)}`), in which case a `where_template` is also captured.
_Avoid_: data query, viz query

**Slicer Option**:
A static `{ value, label, default }` entry from a `ButtonGroup`/`ButtonGroupItem` or a static `Dropdown`/`DropdownOption`. Static slicers have their options declared in the page itself, no query execution needed.
_Avoid_: filter option, dropdown option, button group option

**Dynamic Slicer**:
A `Dropdown` whose options come from runtime query execution, declared via `data={query}`. Not captured in `slicerOptions`; instead captured in `dynamicSlicerOptions` with binding metadata (`bound_query`, `value_field`, `default_value`, `title`). The gateway resolves options at runtime by running the bound query and reading `value_field` from the result rows.
_Avoid_: dynamic dropdown, runtime slicer

**Page**:
An evidence markdown file under `pages/`, mapped to a SvelteKit route. Each `.md` file becomes one Page entry with its route and partial path.
_Avoid_: route, dashboard, markdown file

### Data Layer

**Source Query**:
A SQL file under `sources/<datasource>/*.sql`, materialized to parquet by `evidence build`. Has a 1:1 relationship with its parquet output (table name = file stem). The gateway reads these parquets directly — no SQL execution needed at request time.
_Avoid_: datasource query, source SQL, materialized query

**Execution Target**:
How the gateway accesses a query's data. `parquet` for Source Queries (read the file directly via `parquet_path`); `duckdb` for Page Queries (run `compiled_sql` in DuckDB, which reads attached Source Query parquets). The gateway sets up one DuckDB instance per project, attaches its source parquets under the schemas named in the SQL, and runs page query SQL unmodified.
_Avoid_: data source, connection target, execution context
