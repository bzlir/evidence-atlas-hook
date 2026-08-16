import fs from 'fs';
import path from 'path';

/**
 * Read and parse package.json from the given directory.
 * @param {string} projectRoot
 * @returns {{ scripts?: Record<string, string>, devDependencies?: Record<string, string> }}
 */
export function readPackageJson(projectRoot) {
    const pkgPath = path.join(projectRoot, 'package.json');
    if (!fs.existsSync(pkgPath)) {
        throw new Error(`No package.json found at ${pkgPath}`);
    }
    return JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
}

/**
 * Write package.json (preserving key order as much as possible).
 * @param {string} projectRoot
 * @param {Record<string, any>} pkg
 */
export function writePackageJson(projectRoot, pkg) {
    const pkgPath = path.join(projectRoot, 'package.json');
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
}

/**
 * Check if a string is present in a build script.
 * @param {string | undefined} script
 * @param {string} token
 * @returns {boolean}
 */
export function scriptContains(script, token) {
    if (!script) return false;
    return script.includes(token);
}

/**
 * Append a command to a build script if not already present.
 * Returns the new script and whether a change was made.
 * @param {string | undefined} script
 * @param {string} command
 * @returns {{ script: string; changed: boolean }}
 */
export function appendToScript(script, command) {
    if (!script) {
        return { script: command, changed: true };
    }
    if (scriptContains(script, command)) {
        return { script, changed: false };
    }
    const trimmed = script.trimEnd();
    return {
        script: `${trimmed} && ${command}`,
        changed: true,
    };
}
