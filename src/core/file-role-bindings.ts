import { matchAnyRegex } from '../gate-runtime/text-utils';
import { validationRelativePath } from './project-validation-recipes';

export type DeclaredFileRole = 'source' | 'test';
export type FileRoleBindings = Readonly<Record<string, DeclaredFileRole>>;
const MAXIMUM_FILE_ROLES = 1024;

function pathKey(value: string): string {
    return process.platform === 'win32' ? value.toLowerCase() : value;
}

export function normalizeFileRoleBindings(value: unknown, label = 'file_roles'): FileRoleBindings {
    if (value === undefined) return {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`${label} must be an object of exact repository-relative source/test paths.`);
    }
    const entries = Object.entries(value);
    if (entries.length > MAXIMUM_FILE_ROLES) throw new Error(`${label} exceeds ${MAXIMUM_FILE_ROLES} paths.`);
    const roles: Record<string, DeclaredFileRole> = {};
    for (const [file, role] of entries.sort(([left], [right]) => left.localeCompare(right))) {
        const key = pathKey(validationRelativePath(file, `${label} path`));
        if (role !== 'source' && role !== 'test') throw new Error(`${label}.${file} must be source or test.`);
        if (Object.hasOwn(roles, key)) throw new Error(`${label} contains a duplicate path: ${file}`);
        Object.defineProperty(roles, key, { value: role, enumerable: true });
    }
    return roles;
}

export function mergeFileRoleBindings(...bindings: readonly FileRoleBindings[]): FileRoleBindings {
    const merged: Record<string, DeclaredFileRole> = {};
    for (const binding of bindings) {
        for (const [file, role] of Object.entries(normalizeFileRoleBindings(binding))) {
            if (Object.hasOwn(merged, file) && merged[file] !== role) {
                throw new Error(`Conflicting declared file roles for ${file}.`);
            }
            Object.defineProperty(merged, file, { value: role, enumerable: true, configurable: true });
        }
    }
    return normalizeFileRoleBindings(merged);
}

export function declaredFileRole(file: string, bindings: FileRoleBindings = {}): DeclaredFileRole | undefined {
    const key = pathKey(file.replace(/\\/gu, '/'));
    if (Object.hasOwn(bindings, key)) return bindings[key];
    if (process.platform === 'win32') {
        const match = Object.keys(bindings).find(candidate => pathKey(candidate) === key);
        if (match !== undefined) return bindings[match];
    }
    return undefined;
}

/** Task-local roles are captured in preflight, then shared by every review consumer. */
export function bindTaskTestFileRoles(bindings: FileRoleBindings | undefined, targets: readonly string[]): FileRoleBindings {
    const roles: Record<string, DeclaredFileRole> = { ...bindings };
    for (const target of targets) {
        const key = pathKey(validationRelativePath(target, 'task test path'));
        if (Object.hasOwn(roles, key) && roles[key] !== 'test') throw new Error(`Conflicting declared file roles for ${target}.`);
        Object.defineProperty(roles, key, { value: 'test', enumerable: true, configurable: true });
    }
    return roles;
}

export function isTestScopePath(file: string, testRegexes: readonly string[], bindings?: FileRoleBindings): boolean {
    const role = declaredFileRole(file, bindings);
    return role ? role === 'test' : matchAnyRegex(file.replace(/\\/gu, '/'), [...testRegexes], {
        skipInvalidRegex: true, caseInsensitive: true
    });
}

const SOURCE_E2E_FOLDER = /(?:^|\/)(?:src|lib|app|internal|pkg|cmd|Sources|scripts|bin)\/(?:[^/]+\/)*e2e\//iu;

/** A nested e2e directory in a source tree needs a separate test convention or role. */
export function isReviewTestScopePath(file: string, testRegexes: readonly string[], bindings?: FileRoleBindings): boolean {
    const patterns = SOURCE_E2E_FOLDER.test(file) ? testRegexes.filter(pattern => pattern !== '(^|/)e2e/') : testRegexes;
    return isTestScopePath(file, patterns, bindings);
}

/** A test directory alone is insufficient evidence for suppressing a domain review. */
export function hasReviewTestFileName(file: string, testRegexes: readonly string[]): boolean {
    const name = file.replace(/\\/gu, '/').split('/').pop() ?? '';
    return isTestScopePath(name, testRegexes) || /[a-z0-9](?:Tests?|Spec)\.(?:java|kt|groovy|scala|cs)$/u.test(name);
}

/** Task declarations supplement project hints without rewriting global classification. */
export function createTaskTestScopeMatcher(testRegexes: readonly string[], bindings: FileRoleBindings | undefined,
    targets: readonly string[], support: readonly string[] = []): (file: string) => boolean {
    const tests = new Set(targets.map(pathKey)), inputs = new Set(support.map(pathKey));
    return file => {
        const key = pathKey(file.replace(/\\/gu, '/'));
        return tests.has(key) || !inputs.has(key) && isTestScopePath(file, testRegexes, bindings);
    };
}
