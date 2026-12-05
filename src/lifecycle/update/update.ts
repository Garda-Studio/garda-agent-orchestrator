import { TASK_QUEUE_FILENAME } from '../../core/orchestration-constants';
import { RETIRED_PUBLIC_BUNDLE_ASSETS } from '../../core/public-bundle-assets';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
    bindContainedDestination,
    ensureContainedDirectory,
    removeContainedPath,
    writeContainedFile
} from '../../core/contained-filesystem';
import { ALL_AGENT_ENTRYPOINT_FILES, resolveBundleName } from '../../core/constants';
import { getProviderBridgeDirectoryPaths } from '../../core/provider-registry';
import {
    BUNDLE_SYNC_ITEMS,
    assertCopySourceTree,
    copyPathRecursive,
    createRollbackSnapshot,
    ensureWithinRoot,
    getLifecycleOperationLockPath,
    getSyncBackupMetadataPath,
    getTimestamp,
    getRollbackRecordsPath,
    readSyncBackupMetadata,
    readUpdateSentinel,
    withLifecycleOperationLock,
    validateTargetRoot,
    writeRollbackRecords
} from '../common';
import { resolveUpdateSources } from './update-source';
import { assertNoLinkedPathComponents } from '../rollback/rollback-snapshot-integrity';
import {
    executeUpdatePipelineStages,
    type InstallRunnerOptions,
    type MaterializationRunnerOptions,
    type VerifyRunnerOptions,
    type ManifestRunnerOptions,
    type ContractMigrationResult,
    type ContractMigrationRunnerOptions
} from './update-execution';
import { collectUpdateAnnouncements } from './update-announcements';
import { writeUpdateReport, buildUpdateResult } from './update-reporting';
import { assertNoRuntimeLocksBeforeUpdateApply } from '../lock/runtime-lock-preflight';
import { assertUpdateApplyAllowedInSwitchMode } from './update-off-mode';
import { assertNoActiveTasksBeforeUpdateApply } from './active-task-preflight';
import { assertLifecycleLockHandoff } from '../lock/lifecycle-lock-handoff';
import { traceUpdateProgress } from './update-progress';
import { assertManualSelectorMigrationReady } from './manual-selector-preflight';
import {
    assertCommitGuardHookMetadata,
    resolveCommitGuardHookDestination
} from '../../materialization/install/commit-guard-hook-path';

interface RollbackRecord {
    relativePath: string;
    existed: boolean;
    pathType: string;
}

interface PreSyncBundlePlan {
    readonly backupRoot: string;
    readonly bundleName: string;
    readonly fromVersion: unknown;
    readonly allowedItems: ReadonlySet<string>;
    readonly preexistingMap: Readonly<Record<string, unknown>>;
    /** Snapshot paths whose content the pre-sync backup supplies; copying the synced bundle there first is wasted work. */
    readonly replacedSnapshotPaths: ReadonlySet<string>;
}

function planPreSyncBundleSnapshot(targetRoot: string, bundleRoot: string, lifecycleLockHandoff: unknown): PreSyncBundlePlan | null {
    const sentinel = readUpdateSentinel(bundleRoot);
    if (!sentinel || sentinel.phase !== 'lifecycle') return null;
    const inheritedOwner = lifecycleLockHandoff === undefined ? null : assertLifecycleLockHandoff(targetRoot, lifecycleLockHandoff);
    const ownerPath = path.join(getLifecycleOperationLockPath(targetRoot), 'owner.json');
    assertNoLinkedPathComponents(targetRoot, ownerPath);
    const owner: Record<string, unknown> = inheritedOwner ? {
        pid: inheritedOwner.parentPid, operation: 'update', hostname: inheritedOwner.hostname,
        target_root: inheritedOwner.targetRoot, acquired_at_utc: inheritedOwner.acquiredAtUtc
    } : JSON.parse(fs.readFileSync(ownerPath, 'utf8')) as Record<string, unknown>;
    const acquiredAt = Date.parse(String(owner.acquired_at_utc || ''));
    const startedAt = Date.parse(String(sentinel.startedAt || ''));
    if (owner.operation !== 'update' || owner.pid !== (inheritedOwner?.parentPid ?? process.pid)
        || normalizeHostnameValue(owner.hostname) !== normalizeHostnameValue(os.hostname())
        || path.resolve(String(owner.target_root || '')) !== path.resolve(targetRoot)
        || !Number.isFinite(acquiredAt) || !Number.isFinite(startedAt) || startedAt < acquiredAt) {
        throw new Error('Update sync backup belongs to a different lifecycle operation.');
    }
    const backupsRoot = path.join(bundleRoot, 'runtime', 'bundle-backups');
    const backupRoot = path.resolve(String(sentinel.syncBackupRoot || ''));
    assertNoLinkedPathComponents(bundleRoot, backupsRoot);
    const backupName = path.relative(backupsRoot, backupRoot);
    if (!backupName || backupName.startsWith('..') || path.isAbsolute(backupName)
        || backupName.includes(path.sep) || !/^\d{8}-\d{6}(?:-\d{3})?$/.test(backupName)) {
        throw new Error('Update sync backup is not a direct child of the bundle backup root.');
    }
    ensureWithinRoot(backupsRoot, backupRoot, 'Update sync backup');
    assertNoLinkedPathComponents(backupsRoot, backupRoot);
    const metadataPath = getSyncBackupMetadataPath(backupRoot);
    if (path.resolve(String(sentinel.syncBackupMetadataPath || '')) !== path.resolve(metadataPath)) {
        throw new Error('Update sync backup metadata is not bound to the selected backup.');
    }
    const metadata = readSyncBackupMetadata(backupRoot);
    const backupCreatedAt = Date.parse(String(metadata.createdAt || ''));
    if (!Number.isFinite(backupCreatedAt) || backupCreatedAt < acquiredAt || backupCreatedAt > startedAt) {
        throw new Error('Update sync backup metadata belongs to a different lifecycle operation.');
    }
    const allowedItems = new Set<string>([...BUNDLE_SYNC_ITEMS, ...RETIRED_PUBLIC_BUNDLE_ASSETS, 'live/version.json']);
    const plannedItems = sentinel.plannedSyncItems;
    if (!Array.isArray(plannedItems) || !plannedItems.every((item) => typeof item === 'string' && allowedItems.has(item))
        || new Set(plannedItems).size !== plannedItems.length
        || !Array.isArray(metadata.plannedSyncItems)
        || JSON.stringify(metadata.plannedSyncItems) !== JSON.stringify(plannedItems)
        || !Object.prototype.hasOwnProperty.call(metadata.preexistingMap, 'VERSION')
        || plannedItems.some((item) => !Object.prototype.hasOwnProperty.call(metadata.preexistingMap, item))
        || Object.keys(metadata.preexistingMap).some((item) =>
            item !== 'VERSION' && item !== 'live/version.json' && !plannedItems.includes(item))) {
        throw new Error('Update sync backup metadata does not cover the current sync plan and VERSION.');
    }
    const bundleName = resolveBundleName();
    const replacedSnapshotPaths = new Set<string>();
    for (const item of Object.keys(metadata.preexistingMap)) {
        // The nested live version payload is replaced inside the copied live tree, which stays a normal snapshot entry.
        if (item !== 'live/version.json') replacedSnapshotPaths.add(`${bundleName}/${item}`);
    }
    return {
        backupRoot,
        bundleName,
        fromVersion: sentinel.fromVersion,
        allowedItems,
        preexistingMap: metadata.preexistingMap,
        replacedSnapshotPaths
    };
}

function bindPreSyncBundleToSnapshot(
    targetRoot: string, bundleRoot: string, snapshotPath: string, records: RollbackRecord[], plan: PreSyncBundlePlan
): void {
    const { backupRoot, bundleName, allowedItems } = plan;
    assertNoLinkedPathComponents(bundleRoot, snapshotPath);
    for (const [item, existed] of Object.entries(plan.preexistingMap)) {
        if (!allowedItems.has(item) || typeof existed !== 'boolean') {
            throw new Error(`Update sync backup contains an invalid bundle item: ${item}`);
        }
        const relativePath = `${bundleName}/${item}`;
        const nestedLiveVersion = item === 'live/version.json';
        const recordPath = nestedLiveVersion ? `${bundleName}/live` : relativePath;
        const record = records.find((candidate) => candidate.relativePath.replace(/\\/g, '/') === recordPath);
        if (!record) throw new Error(`Rollback snapshot is missing bundle record: ${relativePath}`);
        const snapshotEntry = path.join(snapshotPath, relativePath);
        assertNoLinkedPathComponents(snapshotPath, snapshotEntry);
        if (existed) {
            const backupEntry = path.join(backupRoot, item);
            assertNoLinkedPathComponents(backupRoot, backupEntry);
            if (!fs.existsSync(backupEntry)) throw new Error(`Update sync backup entry is missing: ${item}`);
            assertCopySourceTree(backupEntry);
            removeContainedPath(targetRoot, snapshotEntry, true);
            ensureContainedDirectory(targetRoot, path.dirname(snapshotEntry));
            copyPathRecursive(backupEntry, snapshotEntry, targetRoot);
            if (!nestedLiveVersion) {
                record.existed = true;
                record.pathType = fs.lstatSync(snapshotEntry).isDirectory() ? 'directory' : 'file';
            }
        } else {
            removeContainedPath(targetRoot, snapshotEntry, true);
            if (!nestedLiveVersion) {
                record.existed = false;
                record.pathType = 'missing';
            }
        }
    }
    const versionPath = path.join(snapshotPath, bundleName, 'VERSION');
    if (typeof plan.fromVersion !== 'string'
        || fs.readFileSync(versionPath, 'utf8').trim() !== plan.fromVersion) {
        throw new Error('Rollback snapshot VERSION differs from the current update generation.');
    }
}

interface UpdateTrustContext {
    policy: string;
    overrideUsed: boolean;
    overrideSource: string;
    sourceType: string;
    sourceReference: string;
    gitCommitSha?: string | null;
    requestedPackageSpec?: string | null;
    exactPackageSpec?: string | null;
    resolvedPackageVersion?: string | null;
    resolvedPackageIntegrity?: string | null;
    releaseProvenanceStatus?: string | null;
    releaseProvenanceSummary?: string | null;
    releaseProvenanceRecommendation?: string | null;
}

interface RunUpdateOptions {
    targetRoot: string;
    bundleRoot: string;
    initAnswersPath?: string;
    dryRun?: boolean;
    skipVerify?: boolean;
    skipManifestValidation?: boolean;
    installRunner?: ((options: InstallRunnerOptions) => Record<string, unknown> | void) | null;
    materializationRunner?: ((options: MaterializationRunnerOptions) => Record<string, unknown> | void) | null;
    verifyRunner?: ((options: VerifyRunnerOptions) => unknown) | null;
    manifestRunner?: ((options: ManifestRunnerOptions) => unknown) | null;
    contractMigrationRunner?: ((options: ContractMigrationRunnerOptions) => ContractMigrationResult) | null;
    trustContext?: UpdateTrustContext | null;
    lifecycleLockAlreadyHeld?: boolean;
    lifecycleLockHandoff?: unknown;
}

function isGitPointerFile(rootPath: string): boolean {
    try {
        return !fs.lstatSync(path.join(rootPath, '.git')).isDirectory();
    } catch {
        return false;
    }
}

export function getUpdateRollbackItems(rootPath: string, initAnswersResolvedPath: string): string[] {
    // A linked worktree's .git is a gitdir file: its hooks live in the shared Git directory,
    // outside this root, so a root-relative snapshot cannot contain them.
    const hookItems = isGitPointerFile(rootPath) ? [] : ['.git/hooks/pre-commit'];
    const items = [
        ...ALL_AGENT_ENTRYPOINT_FILES,
        TASK_QUEUE_FILENAME,
        '.claude/settings.local.json',
        '.qwen/settings.json',
        ...getProviderBridgeDirectoryPaths(),
        '.gitignore',
        ...hookItems,
        resolveBundleName() + '/live',
        resolveBundleName() + '/live/docs/project-memory',
        ...BUNDLE_SYNC_ITEMS.map((item) => `${resolveBundleName()}/${item}`),
        ...RETIRED_PUBLIC_BUNDLE_ASSETS.map((item) => `${resolveBundleName()}/${item}`)
    ];

    const rootResolved = path.resolve(rootPath);
    const answersResolved = path.resolve(initAnswersResolvedPath);
    const rel = path.relative(rootResolved, answersResolved).replace(/\\/g, '/');
    items.push(rel);

    return [...new Set(items)].sort();
}

/**
 * The commit guard hook of a linked worktree (or under a core.hooksPath) lives outside the root-relative rollback
 * snapshot, though install may rewrite it. Its bytes are kept here and put back when the update rolls back.
 */
function captureExternalCommitGuardHook(targetRoot: string): (() => void) | null {
    let destination: ReturnType<typeof resolveCommitGuardHookDestination>;
    try {
        if (!fs.existsSync(path.join(targetRoot, '.git'))) return null;
        destination = resolveCommitGuardHookDestination(targetRoot);
    } catch {
        // Install resolves the same destination first and fails there before writing anything.
        return null;
    }
    const { hookPath, root } = destination;
    if (!isGitPointerFile(targetRoot) && path.relative(targetRoot, hookPath) === path.join('.git', 'hooks', 'pre-commit')) return null;
    const stat = fs.lstatSync(hookPath, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) return null;
    const content = stat ? fs.readFileSync(hookPath) : null;
    const mode = stat ? stat.mode & 0o7777 : 0;
    return () => {
        assertCommitGuardHookMetadata(destination);
        if (content === null) {
            if (fs.lstatSync(hookPath, { throwIfNoEntry: false })) removeContainedPath(root, hookPath, false);
            return;
        }
        writeContainedFile(root, hookPath, content);
        fs.chmodSync(hookPath, mode);
    };
}

function normalizeHostnameValue(value: unknown): string {
    return String(value ?? '').trim().toLowerCase();
}

function hasLegacyOuterUpdateLock(normalizedTarget: string, bundleRoot: string): boolean {
    if (!readUpdateSentinel(path.resolve(bundleRoot))) {
        return false;
    }

    const ownerPath = path.join(getLifecycleOperationLockPath(normalizedTarget), 'owner.json');
    if (!fs.existsSync(ownerPath)) {
        return false;
    }

    try {
        const parsed = JSON.parse(fs.readFileSync(ownerPath, 'utf8')) as Record<string, unknown>;
        const ownerTarget = typeof parsed.target_root === 'string' && parsed.target_root.trim()
            ? path.resolve(String(parsed.target_root))
            : null;

        return typeof parsed.pid === 'number'
            && parsed.pid === process.pid
            && normalizeHostnameValue(parsed.hostname) === normalizeHostnameValue(os.hostname())
            && String(parsed.operation || '').trim() === 'update'
            && ownerTarget === normalizedTarget;
    } catch {
        return false;
    }
}

function removeRetiredPublicBundleAssets(targetRoot: string, bundleRoot: string): void {
    for (const item of RETIRED_PUBLIC_BUNDLE_ASSETS) {
        const assetPath = path.join(bundleRoot, item);
        let stat: fs.Stats;
        try {
            stat = fs.lstatSync(assetPath);
        } catch {
            continue;
        }
        // Only ordinary files are retired here; anything else stays for the operator to inspect.
        if (stat.isFile() && stat.nlink === 1) removeContainedPath(targetRoot, assetPath, false);
    }
}

function runValidatedUpdate(
    normalizedTarget: string,
    options: Omit<RunUpdateOptions, 'targetRoot' | 'lifecycleLockAlreadyHeld'>,
    lifecycleLockAlreadyHeld: boolean
) {
    const {
        bundleRoot,
        initAnswersPath = path.join(resolveBundleName(), 'runtime', 'init-answers.json'),
        dryRun = false,
        skipVerify = false,
        skipManifestValidation = false,
        installRunner = null,
        materializationRunner = null,
        verifyRunner = null,
        manifestRunner = null,
        contractMigrationRunner = null,
        trustContext = null
    } = options;
    assertUpdateApplyAllowedInSwitchMode({
        targetRoot: normalizedTarget,
        bundleRoot,
        applyRequested: true,
        dryRun,
        commandName: 'update apply'
    });
    if (!dryRun) assertNoActiveTasksBeforeUpdateApply(normalizedTarget);

    traceUpdateProgress('lifecycle:resolve-sources');
    const sources = resolveUpdateSources(normalizedTarget, initAnswersPath, bundleRoot);
    const timestamp = getTimestamp();
    const rollbackSnapshotRelativePath = `${resolveBundleName()}/runtime/update-rollbacks/update-${timestamp}`;
    const rollbackSnapshotPath = path.join(normalizedTarget, rollbackSnapshotRelativePath);
    const rollbackRecordsRelativePath = `${rollbackSnapshotRelativePath}/${path.basename(getRollbackRecordsPath(rollbackSnapshotPath))}`;
    const updateReportRelativePath = `${resolveBundleName()}/runtime/update-reports/update-${timestamp}.md`;
    const updateReportPath = path.join(normalizedTarget, updateReportRelativePath);

    let rollbackSnapshotCreated = false;
    let rollbackRecordCount = 0;
    let rollbackRecords: RollbackRecord[] = [];

    const effectiveTrustContext: UpdateTrustContext = trustContext || {
        policy: 'unknown',
        overrideUsed: false,
        overrideSource: 'none',
        sourceType: 'unknown',
        sourceReference: 'unknown',
        gitCommitSha: null,
        requestedPackageSpec: null,
        exactPackageSpec: null,
        resolvedPackageVersion: null,
        resolvedPackageIntegrity: null,
        releaseProvenanceStatus: null,
        releaseProvenanceSummary: null,
        releaseProvenanceRecommendation: null
    };

    if (!dryRun) {
        assertNoRuntimeLocksBeforeUpdateApply(bundleRoot);
        bindContainedDestination(normalizedTarget, updateReportPath);
        assertManualSelectorMigrationReady(normalizedTarget, bundleRoot, bundleRoot);
    }

    if (!dryRun) {
        if (options.lifecycleLockHandoff !== undefined) assertLifecycleLockHandoff(normalizedTarget, options.lifecycleLockHandoff);
        ensureContainedDirectory(normalizedTarget, path.dirname(rollbackSnapshotPath));
        traceUpdateProgress('lifecycle:snapshot');
        const rollbackItems = getUpdateRollbackItems(normalizedTarget, sources.initAnswersResolvedPath);
        const preSyncPlan = planPreSyncBundleSnapshot(normalizedTarget, bundleRoot, options.lifecycleLockHandoff);
        rollbackRecords = createRollbackSnapshot(normalizedTarget, rollbackSnapshotPath, rollbackItems, {
            contentDeferredPaths: preSyncPlan?.replacedSnapshotPaths
        }) as RollbackRecord[];
        if (preSyncPlan) bindPreSyncBundleToSnapshot(normalizedTarget, bundleRoot, rollbackSnapshotPath, rollbackRecords, preSyncPlan);
        writeRollbackRecords(rollbackSnapshotPath, rollbackRecords);
        rollbackRecordCount = rollbackRecords.length;
        rollbackSnapshotCreated = true;
        // An older runtime may have synced these guides before this lifecycle; the snapshot above restores them on rollback.
        removeRetiredPublicBundleAssets(normalizedTarget, bundleRoot);
    }

    traceUpdateProgress('lifecycle:pipeline');
    const restoreExternalCommitGuardHook = dryRun ? null : captureExternalCommitGuardHook(normalizedTarget);
    let stageResult: ReturnType<typeof executeUpdatePipelineStages>;
    try {
        stageResult = executeUpdatePipelineStages({
            normalizedTarget,
            bundleRoot,
            dryRun,
            skipVerify,
            skipManifestValidation,
            lifecycleLockAlreadyHeld,
            sources,
            runners: {
                installRunner,
                materializationRunner,
                verifyRunner,
                manifestRunner,
                contractMigrationRunner
            },
            rollbackSnapshotCreated,
            rollbackSnapshotPath,
            rollbackRecords
        });
    } catch (error: unknown) {
        // The pipeline throws after its snapshot rollback; the hook outside the snapshot rolls back with it.
        try {
            restoreExternalCommitGuardHook?.();
        } catch (restoreError: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            const restoreMessage = restoreError instanceof Error ? restoreError.message : String(restoreError);
            throw new Error(`${message} Restoring the shared commit guard hook failed: ${restoreMessage}`);
        }
        throw error;
    }
    const announcements = !dryRun
        ? collectUpdateAnnouncements(bundleRoot, sources.previousVersion, stageResult.updatedVersion)
        : {
            updateMessages: [],
            releaseNotes: [],
            warnings: []
        };

    if (!dryRun) {
        traceUpdateProgress('lifecycle:report');
        writeUpdateReport(updateReportPath, {
            normalizedTarget,
            initAnswersResolvedPath: sources.initAnswersResolvedPath,
            rollbackSnapshotRelativePath,
            rollbackRecordsRelativePath,
            rollbackRecordCount,
            rollbackStatus: stageResult.rollbackStatus,
            trustContext: effectiveTrustContext,
            previousVersion: sources.previousVersion,
            previousVersionSource: sources.previousVersionSource,
            bundleVersion: sources.bundleVersion,
            stageResult,
            announcements
        });
    }

    return buildUpdateResult({
        normalizedTarget,
        sources,
        trustContext: effectiveTrustContext,
        rollbackSnapshotRelativePath,
        rollbackRecordsRelativePath,
        rollbackSnapshotCreated,
        rollbackRecordCount,
        stageResult,
        dryRun,
        updateReportRelativePath,
        announcements
    });
}

export function runUpdate(options: RunUpdateOptions) {
    const {
        targetRoot,
        lifecycleLockAlreadyHeld = false,
        ...validatedOptions
    } = options;

    const normalizedTarget = validateTargetRoot(targetRoot, validatedOptions.bundleRoot);
    const inheritedLock = validatedOptions.lifecycleLockHandoff !== undefined;
    if (inheritedLock) assertLifecycleLockHandoff(normalizedTarget, validatedOptions.lifecycleLockHandoff);
    const effectiveLifecycleLockAlreadyHeld = inheritedLock || lifecycleLockAlreadyHeld
        || hasLegacyOuterUpdateLock(normalizedTarget, validatedOptions.bundleRoot);

    if (effectiveLifecycleLockAlreadyHeld) {
        return runValidatedUpdate(normalizedTarget, validatedOptions, true);
    }

    if (!validatedOptions.dryRun) assertNoActiveTasksBeforeUpdateApply(normalizedTarget);
    return withLifecycleOperationLock(normalizedTarget, 'update', () => (
        runValidatedUpdate(normalizedTarget, validatedOptions, false)
    ));
}
