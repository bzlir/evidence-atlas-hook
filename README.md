# @evidence-atlas/hook

Build-time metadata extraction hook for [Evidence BI](https://evidence.dev) projects. Consumed by the [evidence-atlas](https://github.com/bzlir/evidence-atlas) gateway.

## What it does

Runs after `evidence build` and emits `build/api/atlas-metadata.json` — a single file describing an evidence project's queries, vizes, slicer options, and pages. The gateway reads only this file; it never calls node modules or parses evidence source itself.

## Install

```bash
npm install -D @evidence-atlas/hook
npx atlas-evidence init
```

`init` modifies your `package.json` build script to chain `atlas-evidence` after `evidence build`:

```json
"scripts": {
  "build": "evidence build && atlas-evidence"
}
```

## Use

```bash
npm run build
# → build/api/atlas-metadata.json
```

For debugging, the hook can be run standalone:

```bash
npx atlas-evidence build [project-path]
```

## Supported evidence versions

`@evidence-dev/evidence >= 39`. Outside this range the hook refuses to start. The supported range pins `svelte@^4`, `mdsvex@^0.11`, and `@evidence-dev/preprocess@>=5.0.0 <7.0.0` via the umbrella's exact peer pins.

## Project layout

See [CONTEXT.md](./CONTEXT.md) for the domain model and term definitions.
