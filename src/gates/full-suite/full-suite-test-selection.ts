import * as path from 'node:path';
import * as fs from 'node:fs';
import { parseCommandChain } from '../../core/command-line';
import { getClassificationConfig } from '../preflight/classify-change-config';
import { matchAnyRegex } from '../../gate-runtime/text-utils';

/** Reject provable exclusions, not infer semantic coverage from a successful command. */
export function getFullSuiteTestSelectionViolations(repoRoot: string, command: string, changedFiles: readonly string[]): string[] {
    const patterns = getClassificationConfig(repoRoot).test_trigger_regexes;
    const tests = changedFiles.map(file => file.replace(/\\/gu, '/'))
        .filter(file => matchAnyRegex(file, patterns, { caseInsensitive: true }) && fs.existsSync(path.resolve(repoRoot, file)));
    if (!tests.length) return [];
    let tokens: string[];
    try { const chain = parseCommandChain(command); if (chain.length !== 1) return []; tokens = chain[0]; }
    catch { return []; } // The command-contract guard handles invalid syntax.
    const executable = path.posix.basename((tokens[0] || '').replace(/\\/gu, '/')).toLowerCase();
    let excluded: string[] = [];
    if (/^(?:mvn|mvnw)(?:\.cmd|\.bat|\.exe)?$/u.test(executable)) {
        const selectors = tokens.filter(token => /^-D(?:test|it.test)=/u.test(token));
        if (selectors.length) {
            // Exact class selectors are decisive. Complex expressions are not guessed.
            const values = selectors.flatMap(token => token.slice(token.indexOf('=') + 1).split(','));
            if (values.every(value => /^[A-Za-z_$][\w.$]*(?:#[\w$]+)?$/u.test(value))) {
                const classes = values.map(value => value.split('#')[0]);
                excluded = tests.filter(file => /\.(?:java|kt|groovy)$/u.test(file)
                    && !classes.some(name => file.endsWith('/' + name.replace(/\./gu, '/') + path.posix.extname(file))));
            }
        }
    } else if ((/^(?:node|python[0-9.]*|pytest)(?:\.exe)?$/u.test(executable)
        && (executable.startsWith('pytest') || tokens.includes('--test') || tokens.includes('pytest')))
        || /^(?:vitest|jest)(?:\.cmd|\.exe)?$/u.test(executable)) {
        const targets = tokens.slice(1).filter(token => !token.startsWith('-') && !token.includes('=')
            && matchAnyRegex(token.split('::')[0], patterns, { caseInsensitive: true }))
            .map(token => token.split('::')[0].replace(/\\/gu, '/').replace(/^\.\//u, ''));
        if (targets.length && targets.every(target => !/[*?\[\]{}]/u.test(target))) {
            excluded = tests.filter(file => !targets.some(target => file === target || file.startsWith(target.replace(/\/$/u, '') + '/')));
        }
    }
    return excluded.length ? ['Configured test command explicitly excludes current changed tests: ' + excluded.join(', ')
        + '. Select current task tests through the audited workflow test-selection route (or an operator-approved project runner), refresh preflight, and rerun validation. Do not disable the test gate.'] : [];
}
