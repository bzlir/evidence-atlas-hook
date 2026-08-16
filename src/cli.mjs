#!/usr/bin/env node

import { collectMetadata, writeMetadata } from './metadata.mjs';
import {
    readPackageJson,
    writePackageJson,
    scriptContains,
    appendToScript,
} from './package-json.mjs';

const BINARY_NAME = 'atlas-evidence';
const BUILD_COMMAND = 'atlas-evidence';

function printHelp() {
    console.log(`
${BINARY_NAME} — Evidence-atlas metadata extraction hook

Usage:
  ${BINARY_NAME} init          Modify package.json build script to run atlas-evidence after evidence build
  ${BINARY_NAME} build          Scan evidence project and generate build/api/atlas-metadata.json
  ${BINARY_NAME} build [path]   Scan a specific project path

The hook runs after \`evidence build\` and produces:
  build/api/atlas-metadata.json
    - queries: { name: { compiled_sql, input_sql, inline, compiled, compile_error } }
    - vizes: [ { component_type, bound_query, where_template, page, partial, ordinal } ]
    - slicerOptions: { slicer_name: [ { value, label, default } ] }
    - pages: [ { route, partial } ]
`);
}

async function init() {
    const projectRoot = process.cwd();
    const pkg = readPackageJson(projectRoot);

    pkg.scripts = pkg.scripts || {};
    const buildScript = pkg.scripts.build;

    if (scriptContains(buildScript, BUILD_COMMAND)) {
        console.log(`✓ "${BUILD_COMMAND}" already present in build script.`);
        console.log(`  "build": "${buildScript}"`);
        console.log();
        console.log('Run:');
        console.log('  npm run build');
        console.log();
        console.log('This will generate:');
        console.log('  build/api/atlas-metadata.json');
        return;
    }

    const { script: newScript, changed } = appendToScript(buildScript, BUILD_COMMAND);
    if (!changed) {
        console.log('No changes needed.');
        return;
    }

    pkg.scripts.build = newScript;
    writePackageJson(projectRoot, pkg);

    console.log(`✓ Added "${BUILD_COMMAND}" to the build script.`);
    console.log();
    console.log(`  "build": "${newScript}"`);
    console.log();
    console.log('Run:');
    console.log('  npm run build');
    console.log();
    console.log('This will generate:');
    console.log('  build/api/atlas-metadata.json');
}

async function build(targetPath) {
    const projectRoot = targetPath || process.cwd();
    console.log(`[atlas-evidence] scanning ${projectRoot}`);

    const metadata = await collectMetadata(projectRoot);

    const outPath = await writeMetadata(projectRoot, metadata);

    console.log(
        `[atlas-evidence] wrote ${outPath}: ` +
            `${Object.keys(metadata.queries).length} queries, ` +
            `${metadata.vizes.length} vizes, ` +
            `${Object.keys(metadata.slicerOptions).length} slicers, ` +
            `${metadata.pages.length} pages`
    );

    if (metadata.errors.length > 0) {
        console.warn(`[atlas-evidence] ${metadata.errors.length} error(s):`);
        for (const { file, error } of metadata.errors) {
            console.warn(`  ${file}: ${error}`);
        }
    }
}

async function main() {
    const [subcommand, ...args] = process.argv.slice(2);

    switch (subcommand) {
        case 'init':
            await init();
            break;
        case 'build':
            await build(args[0]);
            break;
        case '--help':
        case '-h':
            printHelp();
            break;
        case undefined:
            // Default behavior: run build when invoked with no subcommand
            // This makes "evidence build && atlas-evidence" work naturally
            await build(args[0]);
            break;
        default:
            console.error(`Unknown command: ${subcommand}`);
            printHelp();
            process.exit(1);
    }
}

main().catch((err) => {
    console.error(`[atlas-evidence] failed:`, err);
    process.exit(1);
});
