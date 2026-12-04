import { isUtf8 } from 'node:buffer';
import { normalizePath } from '../shared/helpers';
import { declaredFileRole, hasReviewTestFileName, isReviewTestScopePath, type FileRoleBindings } from '../../core/file-role-bindings';
import { readValidationFile } from '../../core/project-validation-identity';
import { isPlainRecord } from '../../core/records';
import { CODE_EXTENSION_GROUP, DEFAULT_DEPENDENCY_TRIGGER_REGEXES, DEFAULT_TEST_PATH_REGEXES } from '../../policy/default-path-regexes';
import { collectReviewRemediationProtectedBoundarySignals } from '../../policy/review-remediation-mode-policy';
import { getSafeWorktreePathState } from '../workspace/worktree-path-state';
import type { ReviewRemediationFileDelta } from './review-remediation-delta';

const FIXTURE_DATA_PATTERN = /(?:^|\/)(?:__fixtures__|fixtures?|testdata)\/|(?:^|\/)tests?\/(?:[^/]+\/)*?(?:data|resources)\//iu;
// Runner configuration (`phpunit.xml`, `testng.xml`) is not data, so `.xml` is not a data extension.
const TEST_DATA_EXTENSION_PATTERN = /\.(?:json|jsonl|ndjson|ya?ml|csv|tsv|txt|toml|ini)$/iu;
// Test runner configuration whose name does not say config (`.mocharc.*`, `karma.conf.*` match the name pattern).
const TEST_RUNNER_CONFIGURATION_PATTERN = /(?:^|\/)(?:cypress\.json|testng\.xml|phpunit\.xml(?:\.dist)?|pytest\.ini|tox\.ini|setup\.cfg)$/iu;
const DEPENDENCY_MANIFEST_PATTERNS = DEFAULT_DEPENDENCY_TRIGGER_REGEXES.map((pattern) => new RegExp(pattern, 'iu'));
const TEST_CODE_EXTENSION_PATTERN = new RegExp(`\\.${CODE_EXTENSION_GROUP}$`, 'iu');
export const JEST_SNAPSHOT_PATTERN = /(^|\/)__snapshots__\/([^/]+)\.snap$/iu;
// Configuration named by the file itself in any format (`jest.config.json`, `.mocharc.yml`, `test-config.yaml`).
export const CONFIGURATION_FILE_NAME_PATTERN = new RegExp([
    '(?:^|/)\\.env(?:\\.[^/]+)?$',
    '(?:^|/)\\.[^/]+rc(?:\\.[^/]+)?$',
    '(?:^|/)[^/]+\\.config\\.[^/]+$',
    '(?:^|/)[^/]+\\.conf\\.[^/]+$',
    '(?:^|/)[^/]*(?:config|settings)[^/]*\\.(?:jsonc?|xml|ya?ml)$',
    '(?:^|/)(?:(?:local|base|dev|prod|production|staging)_)?settings(?:_[^/]+)?\\.py$',
    '(?:^|/)settings/(?:[^/]+/)*[^/]+\\.py$',
    '\\.gradle(?:\\.kts)?$',
    '(?:^|/)buildSrc/'
].join('|'), 'iu');

export function isRemediationTestCode(entry: ReviewRemediationFileDelta): boolean {
    return (entry.category === 'leaf_test' || entry.category === 'structural_test')
        && entry.current_status === 'text' && TEST_CODE_EXTENSION_PATTERN.test(entry.path)
        && hasReviewTestFileName(entry.path, DEFAULT_TEST_PATH_REGEXES)
        && !isReviewRemediationFixtureDataPath(entry.path)
        && (entry.operation === 'added' && entry.baseline_status === 'missing'
            || entry.operation === 'modified' && entry.baseline_status === 'text' && entry.baseline_mode === entry.current_mode);
}

/** A domain name in a test path does not establish a product boundary. */
export function collectReviewRemediationDeltaBoundarySignals(options: {
    changedFiles: readonly string[];
    preflight?: unknown;
    fileDeltas: readonly ReviewRemediationFileDelta[];
    securityWord?: boolean;
}) {
    const { changedFiles, fileDeltas, preflight } = options;
    const signals = collectReviewRemediationProtectedBoundarySignals({ changedFiles, preflight });
    const testOnly = changedFiles.length > 0 && fileDeltas.length === changedFiles.length
        && changedFiles.every(file => fileDeltas.some(entry => entry.path === file && isRemediationTestCode(entry)));
    const securityTriggered = isPlainRecord(preflight) && isPlainRecord(preflight.triggers) && preflight.triggers.security === true;
    return testOnly ? signals.filter(signal => !['api_contract', 'database'].includes(signal)
        && (options.securityWord || securityTriggered || !['auth_or_permission', 'security'].includes(signal))) : signals;
}

export function isReviewRemediationFixtureDataPath(filePath: string): boolean {
    return FIXTURE_DATA_PATTERN.test(normalizePath(filePath));
}

export function isReviewRemediationDependencyManifestPath(filePath: string, fileRoles?: FileRoleBindings): boolean {
    const normalized = normalizePath(filePath);
    return declaredFileRole(normalized, fileRoles) !== 'test' && !isReviewRemediationFixtureDataPath(normalized)
        && DEPENDENCY_MANIFEST_PATTERNS.some((pattern) => pattern.test(normalized));
}

export interface ReviewRemediationScopeBoundary {
    fileRoles?: FileRoleBindings;
    status: 'OK' | 'BLOCKED';
    previousChangedFiles: string[];
    currentChangedFiles: string[];
    expandedFiles: string[];
    expandedNonTestFiles: string[];
    allowedTestOnlyExpansionFiles: string[];
    allowedDocumentExpansionFiles?: string[];
}

export function normalizeReviewRemediationChangedFiles(values: readonly unknown[]): string[] {
    return [...new Set(values.map((entry) => normalizePath(String(entry || '').trim())).filter(Boolean))].sort();
}

export function isTestLikeRemediationPath(relativePath: string, testTriggerRegexes: readonly string[], fileRoles?: FileRoleBindings): boolean {
    const normalized = normalizePath(relativePath);
    const snapshotTest = normalized.replace(JEST_SNAPSHOT_PATTERN, '$1$2');
    if (snapshotTest !== normalized && declaredFileRole(snapshotTest, fileRoles) === 'source') return false;
    return (isReviewTestScopePath(normalized, testTriggerRegexes, fileRoles)
        || snapshotTest !== normalized && !declaredFileRole(normalized, fileRoles)
        && isReviewTestScopePath(snapshotTest, testTriggerRegexes, fileRoles))
        && !isReviewRemediationDependencyManifestPath(relativePath, fileRoles);
}

/** Data in test scope; harness configuration (`karma.conf.json`, `test-config.yml`, `cypress.json`) is not data. */
export function isTestDataPath(file: string, testTriggerRegexes: readonly string[], fileRoles?: FileRoleBindings): boolean {
    const normalized = normalizePath(file);
    return TEST_DATA_EXTENSION_PATTERN.test(normalized) && !CONFIGURATION_FILE_NAME_PATTERN.test(normalized)
        && !TEST_RUNNER_CONFIGURATION_PATTERN.test(normalized)
        && isTestLikeRemediationPath(file, testTriggerRegexes, fileRoles);
}

export function hasScriptShebang(firstLine: string): boolean {
    return /^\uFEFF?#!/u.test(firstLine);
}

export function isWorktreeTestDataPath(file: string, testTriggerRegexes: readonly string[], fileRoles?: FileRoleBindings,
    repoRoot?: string): boolean {
    if (!isTestDataPath(file, testTriggerRegexes, fileRoles)) return false;
    if (!repoRoot) return true;
    const state = getSafeWorktreePathState(repoRoot, file, { includeContentHashes: false, distinguishAccessErrors: true });
    if (state.status === 'missing') return true;
    if (state.status !== 'file' || (state.mode! & 0o111) !== 0) return false;
    try {
        const { bytes } = readValidationFile(repoRoot, file);
        return isUtf8(bytes) && !bytes.includes(0) && !hasScriptShebang(bytes.toString('utf8', 0, 5));
    } catch { return false; }
}

export function getTaskManualValidationBoundaryFiles(taskId: string, currentChangedFiles: readonly string[]): string[] {
    const normalizedTaskId = String(taskId || '').trim();
    if (!normalizedTaskId) {
        return [];
    }
    const taskManualValidationPath = normalizePath(`garda-agent-orchestrator/runtime/manual-validation/${normalizedTaskId}`);
    const deployedTaskManualValidationPath = normalizePath(`runtime/manual-validation/${normalizedTaskId}`);
    return normalizeReviewRemediationChangedFiles(currentChangedFiles).filter((entry) => (
        entry === taskManualValidationPath
        || entry.startsWith(`${taskManualValidationPath}/`)
        || entry === deployedTaskManualValidationPath
        || entry.startsWith(`${deployedTaskManualValidationPath}/`)
    ));
}

export function assessReviewRemediationScopeBoundary(
    previousChangedFiles: readonly string[],
    currentChangedFiles: readonly string[],
    allowedBoundaryFiles: readonly string[] = [],
    testTriggerRegexes: readonly string[] = [],
    fileRoles?: FileRoleBindings,
    isOrdinaryDocument: (filePath: string) => boolean = () => false
): ReviewRemediationScopeBoundary {
    const previous = normalizeReviewRemediationChangedFiles(previousChangedFiles);
    const current = normalizeReviewRemediationChangedFiles(currentChangedFiles);
    const previousSet = new Set(previous);
    const allowedSet = new Set(normalizeReviewRemediationChangedFiles([...previous, ...allowedBoundaryFiles]));
    const expandedFiles = current.filter((entry) => !previousSet.has(entry));
    // A new document widens no review, so it needs no restart of the whole cycle.
    const unplannedFiles = current.filter((entry) => !allowedSet.has(entry));
    const allowedDocumentExpansionFiles = unplannedFiles.filter((entry) => isOrdinaryDocument(entry));
    const unplannedExpandedFiles = unplannedFiles.filter((entry) => !isOrdinaryDocument(entry));
    const expandedNonTestFiles = unplannedExpandedFiles.filter((entry) => !isTestLikeRemediationPath(entry, testTriggerRegexes, fileRoles));
    const allowedTestOnlyExpansionFiles = unplannedExpandedFiles.filter((entry) => isTestLikeRemediationPath(entry, testTriggerRegexes, fileRoles));
    return {
        ...(fileRoles ? { fileRoles } : {}),
        status: expandedNonTestFiles.length > 0 ? 'BLOCKED' : 'OK',
        previousChangedFiles: previous,
        currentChangedFiles: current,
        expandedFiles,
        expandedNonTestFiles,
        allowedTestOnlyExpansionFiles,
        allowedDocumentExpansionFiles
    };
}
