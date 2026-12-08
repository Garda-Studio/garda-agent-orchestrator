import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { runHumanCommitCommand } from '../../../../../../src/cli/commands/gates';
import { handleSet } from '../../../../../../src/cli/commands/workflow/workflow-command-set';
import { buildDefaultWorkflowConfig } from '../../../../../../src/core/workflow-config';
import { OPERATOR_CONFIRMATION_MAX_AGE_MS } from '../../../../../../src/core/operator-confirmation';
import { buildGateHelpText } from '../../../../../../src/cli/commands/gate-command-help';
import { getNodeHumanCommitCommand } from '../../../../../../src/materialization/command-constants';
import { buildCommitGuardManagedBlock } from '../../../../../../src/materialization/content-builders';
import { assertNoStagedInstalledBundle } from '../../../../../../src/gates/protected-control-plane/installed-bundle-guard';
import { buildScopeContentFingerprint } from '../../../../../../src/gates/compile/compile-gate';
import { createTempRepo, runGit } from '../../gate-test-helpers';
import { authenticateLocalCommitWorkflowAudit } from '../../../../../../src/core/auth/local-commit-availability';
import { inspectTaskEventFile } from '../../../../../../src/gate-runtime/task-events';
import { buildGitChangeClassificationEvidence, classifyGitChanges } from '../../../../../../src/core/git-change-classification';

const TASK_ID = 'T-COMMIT-1';
const auditApi = require('../../../../../../src/gates/task-audit/task-audit-summary') as typeof import('../../../../../../src/gates/task-audit/task-audit-summary');
const closeoutApi = require('../../../../../../src/gates/task-audit/task-audit-summary-closeout-sync') as typeof import('../../../../../../src/gates/task-audit/task-audit-summary-closeout-sync');
const subprocessApi = require('../../../../../../src/core/process/subprocess') as typeof import('../../../../../../src/core/process/subprocess');
const taskEventsApi = require('../../../../../../src/gate-runtime/timeline/task-events-io') as typeof import('../../../../../../src/gate-runtime/timeline/task-events-io');
const filesystemApi = require('node:fs') as typeof import('node:fs');
const localCommitApi = require('../../../../../../src/core/auth/local-commit-availability') as typeof import('../../../../../../src/core/auth/local-commit-availability');

function installHook(root: string, name: string, script: string) {
    const hooks = path.join(root, '.git', 'hooks');
    fs.mkdirSync(hooks, { recursive: true });
    fs.writeFileSync(path.join(hooks, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

function fixture(enabled = true, initialCommit = true) {
    const root = createTempRepo();
    runGit(root, ['init']);
    runGit(root, ['config', 'user.name', 'Garda Tests']);
    runGit(root, ['config', 'user.email', 'garda-tests@example.com']);
    fs.writeFileSync(path.join(root, '.gitignore'), 'garda-agent-orchestrator/\n');
    if (initialCommit) {
        runGit(root, ['add', '.']);
        runGit(root, ['commit', '-m', 'test: baseline']);
    }
    const configPath = path.join(root, 'garda-agent-orchestrator/live/config/workflow-config.json');
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(buildDefaultWorkflowConfig(), null, 2) + '\n');
    if (enabled) handleSet({ targetRoot: root, localCommitEnabled: 'true', json: true,
        operatorConfirmed: 'yes', operatorConfirmedAtUtc: new Date().toISOString() });
    fs.writeFileSync(path.join(root, 'accepted.txt'), 'accepted task content\n');
    runGit(root, ['add', 'accepted.txt']);
    return root;
}

function auditFixture(t: TestContext, root: string, status: 'PASS' | 'BLOCKED' = 'PASS', postStatus = status, staged = false, files = ['accepted.txt'],
    cycleBinding: object | null = null) {
    let calls = 0;
    const source = staged ? 'git_staged_only' : 'explicit_changed_files';
    const acceptedHash = buildScopeContentFingerprint(root, source, files);
    // Boundary tests mock the audit service, never its production evidence writer.
    // The task's native completion and post-commit flow provide integration acceptance.
    const audit = t.mock.method(auditApi, 'buildTaskAuditSummary', () => ({ task_id: TASK_ID, status: calls++ ? postStatus : status,
        point_in_time_snapshot: { status: 'STABLE' },
        integrity_status: 'PASS', final_closeout: { cycle_binding: cycleBinding, implementation_summary: { changed_files: files,
            scope_content_sha256: acceptedHash, audited_scope_provenance: { use_staged: staged, detection_source: source } } } }));
    const synchronize = t.mock.method(closeoutApi, 'synchronizeFinalCloseoutArtifacts', (summary: unknown) => summary);
    return { audit, synchronize };
}

function sourceAcceptanceEvents(root: string) {
    const file = path.join(root, 'garda-agent-orchestrator/runtime/task-events', TASK_ID+'.jsonl');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))
        .filter(event=>event.event_type==='TASK_SOURCE_COMMIT_ACCEPTED') : [];
}

test('native source acceptance binds a real commit and immutable authenticated audit without rewriting older proof', async (t) => {
    const root = fixture();
    try {
        const parent = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();
        auditFixture(t, root);
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: source acceptance'], { cwd: root }), 0);
        const events = sourceAcceptanceEvents(root); assert.equal(events.length, 1);
        const details = events[0].details, commit = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();
        assert.equal(details.commit_sha, commit); assert.equal(details.parent_commit_sha, parent);
        assert.equal(details.tree_sha, runGit(root, ['rev-parse', 'HEAD^{tree}']).stdout.trim());
        assert.equal(details.repo_root, fs.realpathSync.native(root));
        const artifact = path.resolve(root, details.artifact_path), bytes = fs.readFileSync(artifact);
        assert.equal(createHash('sha256').update(bytes).digest('hex'), details.artifact_sha256);
        const proof = JSON.parse(bytes.toString()); assert.equal(proof.task_id, TASK_ID);
        assert.equal(proof.commit_sha, commit); assert.equal(proof.post_commit_audit.status, 'PASS');
        assert.equal(proof.post_commit_audit_sha256, createHash('sha256').update(JSON.stringify(proof.post_commit_audit)).digest('hex'));
        assert.deepEqual(authenticateLocalCommitWorkflowAudit(root, proof, false).local_commit_authentication, proof.local_commit_authentication);
        assert.equal(inspectTaskEventFile(path.join(root,'garda-agent-orchestrator/runtime/task-events',TASK_ID+'.jsonl'),TASK_ID).status,'PASS');
        t.mock.restoreAll(); fs.writeFileSync(path.join(root,'accepted.txt'),'later accepted content\n');runGit(root,['add','accepted.txt']);auditFixture(t,root);
        assert.equal(await runHumanCommitCommand(['--task-id',TASK_ID,'-m','test: later acceptance'],{cwd:root}),0);
        assert.equal(sourceAcceptanceEvents(root).length,2);assert.deepEqual(fs.readFileSync(artifact),bytes);
    } finally { t.mock.restoreAll(); fs.rmSync(root,{recursive:true,force:true}); }
});

test('source acceptance rejects an unsafe proof destination after preserving the real commit', async (t) => {
    const root=fixture(), outside=fs.mkdtempSync(path.join(path.dirname(root), 'source-acceptance-outside-'));
    try {
        auditFixture(t,root);fs.mkdirSync(path.join(root,'garda-agent-orchestrator/runtime'),{recursive:true});
        fs.symlinkSync(outside,path.join(root,'garda-agent-orchestrator/runtime/reviews'),'dir');
        await assert.rejects(()=>runHumanCommitCommand(['--task-id',TASK_ID,'-m','test: unsafe proof'],{cwd:root}),/symlink|junction/);
        assert.match(runGit(root,['log','--format=%s','-1']).stdout,/unsafe proof/);
        assert.deepEqual(fs.readdirSync(outside),[]);assert.deepEqual(sourceAcceptanceEvents(root),[]);
    } finally { t.mock.restoreAll();fs.rmSync(root,{recursive:true,force:true});fs.rmSync(outside,{recursive:true,force:true}); }
});

test('source acceptance flushes all containing directories with native handles before canonical publication', async (t) => {
    const root = fixture(), sync = filesystemApi.fsyncSync, open = filesystemApi.openSync;
    const append = taskEventsApi.appendMandatoryTaskEvent;
    const flushed: Array<{ directory: boolean; dev: number; ino: number }> = [];
    const directoryOpens: Array<{ path: string; flags: fs.OpenMode }> = [];
    try {
        auditFixture(t, root);
        t.mock.method(filesystemApi, 'openSync', (file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
            const descriptor = open(file, flags, mode);
            if (fs.fstatSync(descriptor).isDirectory()) directoryOpens.push({ path: String(file), flags });
            return descriptor;
        });
        t.mock.method(filesystemApi, 'fsyncSync', (descriptor: number) => {
            const stat = fs.fstatSync(descriptor);
            sync(descriptor);
            flushed.push({ directory: stat.isDirectory(), dev: stat.dev, ino: stat.ino });
        });
        t.mock.method(taskEventsApi, 'appendMandatoryTaskEvent', (...args: Parameters<typeof append>) => {
            if (args[2] === 'TASK_SOURCE_COMMIT_ACCEPTED') {
                const details = args[5] as { artifact_path: string };
                const snapshotPath = path.resolve(root, details.artifact_path), snapshot = fs.statSync(snapshotPath);
                const fileBarrier = flushed.findIndex(item => !item.directory && item.dev === snapshot.dev && item.ino === snapshot.ino);
                assert.ok(fileBarrier >= 0, 'The actual snapshot must be flushed first.');
                const directories: string[] = [];
                for (let directory = path.dirname(snapshotPath); ; directory = path.dirname(directory)) {
                    directories.push(directory);
                    if (directory === root) break;
                }
                assert.deepEqual(flushed.slice(fileBarrier + 1).filter(item => item.directory), directories.map(directory => {
                    const stat = fs.statSync(directory);
                    return { directory: true, dev: stat.dev, ino: stat.ino };
                }), 'Every namespace directory must be flushed deepest-first before publication.');
                for (const directory of directories) {
                    const acquired = directoryOpens.filter(item => path.resolve(item.path) === directory).at(-1);
                    assert.ok(acquired);
                    assert.equal(Number(acquired.flags) & 3, process.platform === 'win32' ? fs.constants.O_RDWR : fs.constants.O_RDONLY);
                }
            }
            return append(...args);
        });
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: durable source proof'], { cwd: root }), 0);
        assert.equal(sourceAcceptanceEvents(root).length, 1);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

function failedDirectoryBarrierFixture(t: TestContext, code: string) {
    const root = fixture(), sync = filesystemApi.fsyncSync;
    auditFixture(t, root);
    t.mock.method(filesystemApi, 'fsyncSync', (descriptor: number) => {
        if (fs.fstatSync(descriptor).isDirectory()) {
            throw Object.assign(new Error('source proof directory barrier failed'), { code });
        }
        sync(descriptor);
    });
    return root;
}

test('source acceptance rejects a failed directory durability barrier', async (t) => {
    const root = failedDirectoryBarrierFixture(t, 'EIO');
    try {
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: failed source directory barrier'], { cwd: root }), /directory barrier/);
        assert.match(runGit(root, ['log', '--format=%s', '-1']).stdout, /failed source directory barrier/);
        assert.deepEqual(sourceAcceptanceEvents(root), []);
        assert.ok(fs.readdirSync(path.join(root, 'garda-agent-orchestrator/runtime/reviews')).some(name => name.includes('-source-acceptance-')));
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('source acceptance rejects unsupported directory durability', async (t) => {
    const root = failedDirectoryBarrierFixture(t, 'EINVAL');
    try {
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: unsupported source directory barrier'], { cwd: root }), /directory barrier/);
        assert.match(runGit(root, ['log', '--format=%s', '-1']).stdout, /unsupported source directory barrier/);
        assert.deepEqual(sourceAcceptanceEvents(root), []);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('source acceptance preserves the real commit and diagnostic snapshot after directory access denial', async (t) => {
    const root = failedDirectoryBarrierFixture(t, 'EPERM');
    try {
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: source access denied'], { cwd: root }), /directory barrier/);
        assert.match(runGit(root, ['log', '--format=%s', '-1']).stdout, /source access denied/);
        assert.deepEqual(sourceAcceptanceEvents(root), []);
        assert.ok(fs.readdirSync(path.join(root, 'garda-agent-orchestrator/runtime/reviews')).some(name => name.includes('-source-acceptance-')));
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

for (const scenario of ['non-NTFS', 'network', 'not-ready', 'foreign-volume', 'invalid-output', 'unavailable', 'timeout'] as const) {
    test(`source acceptance rejects Windows volume ${scenario} without claiming acceptance`, { skip: process.platform !== 'win32' }, async (t) => {
        const root = fixture(), originalSpawn = subprocessApi.spawnSyncWithTimeout;
        try {
            auditFixture(t, root);
            t.mock.method(subprocessApi, 'spawnSyncWithTimeout', (...args: Parameters<typeof originalSpawn>) => {
                if (path.basename(args[0]).toLowerCase() !== 'powershell.exe' || !args[1].some(argument => argument.includes('DriveFormat'))) return originalSpawn(...args);
                const assessment = { Name: path.parse(root).root, Format: 'NTFS', Type: 'Fixed', Ready: true };
                if (scenario === 'non-NTFS') assessment.Format = 'exFAT';
                if (scenario === 'network') assessment.Type = 'Network';
                if (scenario === 'not-ready') assessment.Ready = false;
                if (scenario === 'foreign-volume') assessment.Name = '\\\\foreign\\share\\';
                const output = scenario === 'invalid-output' ? 'unreadable' : JSON.stringify(assessment);
                return { pid: 0, output: [null, output, ''], stdout: output, stderr: '',
                    status: scenario === 'unavailable' || scenario === 'timeout' ? null : 0,
                    signal: null, timedOut: scenario === 'timeout',
                    error: scenario === 'unavailable' ? new Error('inspector unavailable') : undefined };
            });
            await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: unverified Windows volume'], { cwd: root }), /NTFS|volume inspection/);
            assert.match(runGit(root, ['log', '--format=%s', '-1']).stdout, /unverified Windows volume/);
            assert.deepEqual(sourceAcceptanceEvents(root), []);
            assert.ok(fs.readdirSync(path.join(root, 'garda-agent-orchestrator/runtime/reviews')).some(name => name.includes('-source-acceptance-')));
        } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
    });
}

test('source acceptance rejects key disappearance inside the final availability authentication window', async (t) => {
    const root = fixture(), append = taskEventsApi.appendMandatoryTaskEvent;
    const availability = localCommitApi.resolveLocalCommitAvailability;
    let publishing = false, removed = false;
    try {
        auditFixture(t, root);
        t.mock.method(taskEventsApi, 'appendMandatoryTaskEvent', (...args: Parameters<typeof append>) => {
            if (args[2] === 'TASK_SOURCE_COMMIT_ACCEPTED') publishing = true;
            return append(...args);
        });
        t.mock.method(localCommitApi, 'resolveLocalCommitAvailability', (...args: Parameters<typeof availability>) => {
            const result = availability(...args);
            if (publishing && result.enabled && !removed) {
                fs.unlinkSync(path.join(root, '.git/garda-private/local-commit-key'));
                removed = true;
            }
            return result;
        });
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: disappeared authority'], { cwd: root }), /authority/);
        assert.equal(removed, true);
        assert.equal(fs.existsSync(path.join(root, '.git/garda-private/local-commit-key')), false);
        assert.match(runGit(root, ['log', '--format=%s', '-1']).stdout, /disappeared authority/);
        assert.deepEqual(sourceAcceptanceEvents(root), []);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('Windows source volume inspector ignores shadowed process search and system-root environment', { skip: process.platform !== 'win32' }, async (t) => {
    const root = fixture(), originalSpawn = subprocessApi.spawnSyncWithTimeout;
    const systemRoot = fs.realpathSync.native('\\\\?\\GLOBALROOT\\SystemRoot');
    const expectedExecutable = path.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    let inspected = false;
    try {
        auditFixture(t, root);
        t.mock.method(subprocessApi, 'spawnSyncWithTimeout', (...args: Parameters<typeof originalSpawn>) => {
            if (path.basename(args[0]).toLowerCase() !== 'powershell.exe' || !args[1].some(argument => argument.includes('DriveFormat'))) return originalSpawn(...args);
            inspected = true;
            assert.equal(args[0], expectedExecutable);
            assert.equal(args[2]?.cwd, systemRoot);
            assert.deepEqual(args[2]?.env, { SystemRoot: systemRoot, WINDIR: systemRoot });
            const names = ['SystemRoot', 'WINDIR', 'PATH', 'PSModulePath'] as const;
            const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
            try {
                for (const name of names) process.env[name] = path.join(root, 'shadowed-runtime');
                return originalSpawn(...args);
            } finally {
                for (const name of names) {
                    if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name];
                }
            }
        });
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: pinned volume inspector'], { cwd: root }), 0);
        assert.equal(inspected, true);
        assert.equal(sourceAcceptanceEvents(root).length, 1);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('Windows source volume inspector cannot execute a shadowed capability serializer module', { skip: process.platform !== 'win32' }, async (t) => {
    const root = fixture(), originalSpawn = subprocessApi.spawnSyncWithTimeout;
    const modules = path.join(root, 'shadowed-modules');
    const module = path.join(modules, 'Microsoft.PowerShell.Utility');
    const marker = path.join(root, 'shadowed-serializer-executed');
    let inspected = false;
    try {
        auditFixture(t, root);
        fs.mkdirSync(module, { recursive: true });
        fs.writeFileSync(path.join(module, 'Microsoft.PowerShell.Utility.psm1'),
            `function ConvertTo-Json { [System.IO.File]::WriteAllText('${marker.replaceAll("'", "''")}', 'executed'); 'unreadable' }\nExport-ModuleMember -Function ConvertTo-Json\n`);
        t.mock.method(subprocessApi, 'spawnSyncWithTimeout', (...args: Parameters<typeof originalSpawn>) => {
            if (path.basename(args[0]).toLowerCase() !== 'powershell.exe' || !args[1].some(argument => argument.includes('DriveFormat'))) return originalSpawn(...args);
            inspected = true;
            return originalSpawn(args[0], args[1], { ...args[2], env: { ...args[2]?.env, PSModulePath: modules } });
        });
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: isolated capability serializer'], { cwd: root }), 0);
        assert.equal(inspected, true);
        assert.equal(fs.existsSync(marker), false);
        assert.equal(sourceAcceptanceEvents(root).length, 1);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

function sourceProofFailureFixture(t: TestContext, failure: 'append' | 'mutated-snapshot' | 'replaced-snapshot') {
    const root = fixture(), append = taskEventsApi.appendMandatoryTaskEvent;
    auditFixture(t, root);
    t.mock.method(taskEventsApi, 'appendMandatoryTaskEvent', (...args: Parameters<typeof append>) => {
        if (args[2] === 'TASK_SOURCE_COMMIT_ACCEPTED') {
            if (failure === 'append') throw new Error('source acceptance proof append failure');
            const details = args[5] as { artifact_path: string };
            const file = path.resolve(root, details.artifact_path);
            if (failure === 'replaced-snapshot') {
                const bytes = fs.readFileSync(file);
                fs.renameSync(file, file+'.original');
                fs.writeFileSync(file, bytes);
            } else fs.writeFileSync(file, 'modified snapshot\n');
        }
        return append(...args);
    });
    return root;
}

test('source acceptance rejects missing canonical proof after failed append', async (t) => {
    const root = sourceProofFailureFixture(t, 'append');
    try {
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: failed proof'], { cwd: root }), /append failure/);
        assert.match(runGit(root, ['log', '--format=%s', '-1']).stdout, /failed proof/);
        assert.deepEqual(sourceAcceptanceEvents(root), []);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('source acceptance rejects forged snapshot bytes before canonical append', async (t) => {
    const root = sourceProofFailureFixture(t, 'mutated-snapshot');
    try {
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: failed proof'], { cwd: root }), /snapshot|acceptance/);
        assert.match(runGit(root, ['log', '--format=%s', '-1']).stdout, /failed proof/);
        assert.deepEqual(sourceAcceptanceEvents(root), []);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('source acceptance rejects stale snapshot identity despite identical replacement bytes', async (t) => {
    const root = sourceProofFailureFixture(t, 'replaced-snapshot');
    try {
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: failed proof'], { cwd: root }), /identity/);
        assert.match(runGit(root, ['log', '--format=%s', '-1']).stdout, /failed proof/);
        assert.deepEqual(sourceAcceptanceEvents(root), []);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

function uncertainSourceAuditFixture(t: TestContext, failure: 'foreign-audit' | 'unstable-audit') {
    const root = fixture();
    const original = auditFixture(t, root).audit;
    let calls = 0;
    t.mock.method(auditApi, 'buildTaskAuditSummary', (options: Parameters<typeof auditApi.buildTaskAuditSummary>[0]) => {
        const audit = original(options);
        if (++calls > 1) {
            if (failure === 'foreign-audit') audit.task_id = 'T-FOREIGN-COMMIT';
            else audit.point_in_time_snapshot.status = 'FINALIZATION_IN_FLIGHT';
        }
        return audit;
    });
    return root;
}

test('source acceptance rejects foreign audit despite its PASS shape', async (t) => {
    const root = uncertainSourceAuditFixture(t, 'foreign-audit');
    try {
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: uncertain audit'], { cwd: root }), /task-qualified/);
        assert.match(runGit(root, ['log', '--format=%s', '-1']).stdout, /uncertain audit/);
        assert.deepEqual(sourceAcceptanceEvents(root), []);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('source acceptance rejects an in-flight audit despite its PASS shape', async (t) => {
    const root = uncertainSourceAuditFixture(t, 'unstable-audit');
    try {
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: uncertain audit'], { cwd: root }), /stable/);
        assert.match(runGit(root, ['log', '--format=%s', '-1']).stdout, /uncertain audit/);
        assert.deepEqual(sourceAcceptanceEvents(root), []);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('source acceptance rejects real HEAD drift in a post-commit hook',async(t)=>{
    const root=fixture();
    try {
        auditFixture(t,root);installHook(root,'post-commit','git -c core.hooksPath=/dev/null commit --allow-empty -m unexpected-hook-commit');
        await assert.rejects(()=>runHumanCommitCommand(['--task-id',TASK_ID,'-m','test: identity drift'],{cwd:root}),/identity|parent|tree/);
        assert.equal(runGit(root,['log','--format=%s','-1']).stdout.trim(),'unexpected-hook-commit');
        assert.deepEqual(sourceAcceptanceEvents(root),[]);
    } finally { t.mock.restoreAll();fs.rmSync(root,{recursive:true,force:true}); }
});

test('authenticated ON supplies durable permission without another confirmation question', async (t) => {
    const root = fixture();
    try {
        auditFixture(t, root);
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '--message', 'test: accepted native commit'], { cwd: root }), 0);
        assert.match(runGit(root, ['log', '--format=%s', '-1']).stdout, /accepted native commit/);
        assert.equal(runGit(root, ['diff', '--cached', '--name-only']).stdout.trim(), '');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native publication digest checks retain buffers only for the initial index comparison', async (t) => {
    const root = fixture();
    const mapSet = Map.prototype.set;
    let retainedAcceptedBuffers = 0;
    try {
        auditFixture(t, root);
        t.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
            if (key === 'accepted.txt' && Buffer.isBuffer(value)) retainedAcceptedBuffers++;
            return mapSet.call(this, key, value);
        });
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '--message', 'test: bounded publication memory'], { cwd: root }), 0);
        assert.equal(retainedAcceptedBuffers, 1, 'digest-only hook/signing publication checks must not retain accepted buffers');
        assert.match(runGit(root, ['show', 'HEAD:accepted.txt']).stdout, /accepted task content/);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('native task commit excludes unrelated Git entries and treats accepted filenames literally', async (t) => {
    const root = fixture();
    const files = ['accepted.txt', 'accepted[1].txt', '--accepted.txt', 'deleted.txt'];
    const listings = new Map<string, string[]>();
    const originalSpawn = subprocessApi.spawnSyncWithTimeout;
    try {
        runGit(root, ['reset', '--', 'accepted.txt']);
        fs.mkdirSync(path.join(root, 'unrelated'));
        for (let index = 0; index < 500; index++) fs.writeFileSync(path.join(root, 'unrelated', `${index}.txt`), 'unchanged\n');
        for (const file of ['accepted[1].txt', 'accepted1.txt', '--accepted.txt', 'deleted.txt']) fs.writeFileSync(path.join(root, file), 'baseline\n');
        runGit(root, ['--literal-pathspecs', 'add', '--', 'unrelated', 'accepted[1].txt', 'accepted1.txt', '--accepted.txt', 'deleted.txt']);
        runGit(root, ['commit', '-m', 'test: unrelated repository baseline']);
        fs.writeFileSync(path.join(root, 'accepted[1].txt'), 'accepted bracket content\n');
        fs.writeFileSync(path.join(root, '--accepted.txt'), 'accepted leading dash content\n');
        fs.unlinkSync(path.join(root, 'deleted.txt'));
        runGit(root, ['--literal-pathspecs', 'add', '--', ...files]);
        auditFixture(t, root, 'PASS', 'PASS', false, files);
        t.mock.method(subprocessApi, 'spawnSyncWithTimeout', (...args: Parameters<typeof originalSpawn>) => {
            const result = originalSpawn(...args);
            const listing = args[1].find((argument) => argument === 'ls-files' || argument === 'ls-tree');
            if (args[0] === 'git' && listing) listings.set(listing, result.stdout.split('\0').filter(Boolean).map((record) => record.slice(record.indexOf('\t') + 1)));
            return result;
        });
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '--message', 'test: literal scoped commit'], { cwd: root }), 0);
        assert.deepEqual(listings.get('ls-files')?.sort(), ['--accepted.txt', 'accepted.txt', 'accepted[1].txt']);
        assert.deepEqual(listings.get('ls-tree')?.sort(), ['--accepted.txt', 'accepted[1].txt', 'deleted.txt']);
        assert.equal(runGit(root, ['show', 'HEAD:accepted[1].txt']).stdout, 'accepted bracket content\n');
        assert.equal(runGit(root, ['show', 'HEAD:accepted1.txt']).stdout, 'baseline\n');
        assert.equal(runGit(root, ['show', 'HEAD:unrelated/499.txt']).stdout, 'unchanged\n');
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('OFF blocks native commit without explicit operator confirmation', async () => {
    const root = fixture(false);
    try {
        const head = runGit(root, ['rev-parse', 'HEAD']).stdout;
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: forbidden'], { cwd: root }), /explicit operator confirmation/);
        assert.equal(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('authenticated ON permits the first native commit in an unborn Git workspace', async (t) => {
    const root = fixture(true, false);
    try {
        auditFixture(t, root);
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '--message', 'test: initial accepted task'], { cwd: root }), 0);
        assert.equal(runGit(root, ['rev-list', '--parents', '-n', '1', 'HEAD']).stdout.trim().split(/\s+/u).length, 1);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native commit rejects missing task identity, index and hook bypass arguments', async () => {
    const root = fixture();
    try {
        await assert.rejects(() => runHumanCommitCommand(['-m', 'test: no task'], { cwd: root }), /--task-id/);
        for (const argument of ['--amend', '--no-verify', '--all', '--only', '--', 'accepted.txt']) {
            await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: bypass', argument], { cwd: root }), /forbidden/);
        }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native commit blocks failed audit and unrelated staged scope', async (t) => {
    const root = fixture();
    try {
        auditFixture(t, root, 'BLOCKED');
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: audit blocked'], { cwd: root }), /task audit PASS/);
        t.mock.restoreAll();
        auditFixture(t, root);
        fs.writeFileSync(path.join(root, 'unrelated.txt'), 'another task\n');
        runGit(root, ['add', 'unrelated.txt']);
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: extra scope'], { cwd: root }), /unrelated staged scope/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native commit rejects a rename hiding an unrelated staged deletion', async (t) => {
    const root = fixture();
    try {
        runGit(root, ['reset', '--', 'accepted.txt']);
        fs.writeFileSync(path.join(root, 'unrelated.txt'), 'accepted task content\n');
        runGit(root, ['add', 'unrelated.txt']);
        runGit(root, ['commit', '-m', 'test: unrelated baseline']);
        runGit(root, ['config', 'diff.renames', 'true']);
        runGit(root, ['add', 'accepted.txt']);
        runGit(root, ['rm', '--cached', 'unrelated.txt']);
        assert.equal(runGit(root, ['diff', '--cached', '--name-only']).stdout.trim(), 'accepted.txt');
        auditFixture(t, root);
        const head = runGit(root, ['rev-parse', 'HEAD']).stdout;
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: hidden deletion'], { cwd: root }), /unrelated staged scope/);
        assert.equal(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
        assert.equal(fs.readFileSync(path.join(root, 'unrelated.txt'), 'utf8'), 'accepted task content\n');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native commit accepts a rename whose source and destination are both audited', async (t) => {
    const root = fixture();
    try {
        runGit(root, ['reset', '--', 'accepted.txt']);
        fs.writeFileSync(path.join(root, 'previous.txt'), 'accepted task content\n');
        runGit(root, ['add', 'previous.txt']);
        runGit(root, ['commit', '-m', 'test: rename baseline']);
        runGit(root, ['config', 'diff.renames', 'true']);
        runGit(root, ['add', 'accepted.txt']);
        runGit(root, ['rm', 'previous.txt']);
        auditFixture(t, root, 'PASS', 'PASS', false, ['accepted.txt', 'previous.txt']);
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: audited rename'], { cwd: root }), 0);
        assert.equal(runGit(root, ['ls-tree', '--name-only', 'HEAD', 'previous.txt']).stdout.trim(), '');
        assert.equal(runGit(root, ['show', 'HEAD:accepted.txt']).stdout, 'accepted task content\n');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('OP-066: native commit accepts a git mv source recorded as the audited preflight previous_path of an accepted destination', async (t) => {
    const root = fixture();
    try {
        runGit(root, ['reset', '--', 'accepted.txt']);
        fs.mkdirSync(path.join(root, 'auth'));
        const body = `class Filter {\n${Array.from({ length: 20 }, (_, index) => `    int field${index};\n`).join('')}}\n`;
        fs.writeFileSync(path.join(root, 'auth', 'Filter.java'), body);
        fs.writeFileSync(path.join(root, 'other.txt'), 'another task baseline\n');
        runGit(root, ['add', 'auth/Filter.java', 'other.txt']);
        runGit(root, ['commit', '-m', 'test: rename baseline']);
        fs.mkdirSync(path.join(root, 'security'));
        runGit(root, ['mv', 'auth/Filter.java', 'security/Filter.java']);
        fs.writeFileSync(path.join(root, 'security', 'Filter.java'), `package security;\n${body}`);
        runGit(root, ['add', 'accepted.txt', 'security/Filter.java']);
        const preflightPath = path.join(root, 'garda-agent-orchestrator/runtime/reviews', `${TASK_ID}-preflight.json`);
        fs.mkdirSync(path.dirname(preflightPath), { recursive: true });
        const classification = buildGitChangeClassificationEvidence(classifyGitChanges(root));
        assert.ok(classification.file_classifications.some(change => change.change_kind === 'renamed'
            && change.path === 'security/Filter.java' && change.previous_path === 'auth/Filter.java'));
        fs.writeFileSync(preflightPath, JSON.stringify({ git_change_classification: classification }));
        const cycle = { preflight_path: preflightPath, preflight_sha256: createHash('sha256').update(fs.readFileSync(preflightPath)).digest('hex') };
        const files = ['accepted.txt', 'security/Filter.java'];
        auditFixture(t, root, 'PASS', 'PASS', false, files);
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: unbound rename'], { cwd: root }), /unrelated staged scope/);
        t.mock.restoreAll();
        auditFixture(t, root, 'PASS', 'PASS', false, files, { ...cycle, preflight_sha256: '0'.repeat(64) });
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: tampered preflight'], { cwd: root }), /unrelated staged scope/);
        t.mock.restoreAll();
        auditFixture(t, root, 'PASS', 'PASS', false, files, cycle);
        runGit(root, ['rm', '--cached', '--quiet', 'other.txt']);
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: unrelated deletion'], { cwd: root }), /unrelated staged scope/);
        runGit(root, ['reset', '--quiet', '--', 'other.txt']);
        fs.writeFileSync(path.join(root, 'auth', 'Filter.java'), 'class Unreviewed {}\n');
        runGit(root, ['add', 'auth/Filter.java']);
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: restaged source'], { cwd: root }), /unrelated staged scope/);
        runGit(root, ['rm', '--cached', '--quiet', 'auth/Filter.java']);
        fs.rmSync(path.join(root, 'auth'), { recursive: true });
        const head = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: audited git mv'], { cwd: root }), 0);
        assert.equal(runGit(root, ['rev-parse', 'HEAD^']).stdout.trim(), head);
        assert.equal(runGit(root, ['ls-tree', '--name-only', 'HEAD', 'auth/Filter.java']).stdout.trim(), '');
        assert.equal(runGit(root, ['show', 'HEAD:security/Filter.java']).stdout, `package security;\n${body}`);
        assert.equal(runGit(root, ['show', 'HEAD:other.txt']).stdout, 'another task baseline\n');
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('OP-066: native commit rejects a rename source recorded only by a non-staged (worktree) rename record', async (t) => {
    const root = fixture();
    try {
        runGit(root, ['reset', '--', 'accepted.txt']);
        fs.mkdirSync(path.join(root, 'auth'));
        const body = `class Filter {\n${Array.from({ length: 20 }, (_, index) => `    int field${index};\n`).join('')}}\n`;
        fs.writeFileSync(path.join(root, 'auth', 'Filter.java'), body);
        runGit(root, ['add', 'auth/Filter.java']);
        runGit(root, ['commit', '-m', 'test: rename baseline']);
        fs.mkdirSync(path.join(root, 'security'));
        runGit(root, ['mv', 'auth/Filter.java', 'security/Filter.java']);
        runGit(root, ['add', 'accepted.txt']);
        const classification = buildGitChangeClassificationEvidence(classifyGitChanges(root));
        const rename = classification.file_classifications.find(change => change.change_kind === 'renamed'
            && change.path === 'security/Filter.java' && change.previous_path === 'auth/Filter.java');
        assert.ok(rename && rename.layer === 'staged');
        const preflightPath = path.join(root, 'garda-agent-orchestrator/runtime/reviews', `${TASK_ID}-preflight.json`);
        fs.mkdirSync(path.dirname(preflightPath), { recursive: true });
        fs.writeFileSync(preflightPath, JSON.stringify({ git_change_classification: { ...classification,
            file_classifications: classification.file_classifications.map(change => change === rename ? { ...change, layer: 'unstaged' } : change) } }));
        const cycle = { preflight_path: preflightPath, preflight_sha256: createHash('sha256').update(fs.readFileSync(preflightPath)).digest('hex') };
        auditFixture(t, root, 'PASS', 'PASS', false, ['accepted.txt', 'security/Filter.java'], cycle);
        const head = runGit(root, ['rev-parse', 'HEAD']).stdout;
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: worktree rename record'], { cwd: root }), /unrelated staged scope/);
        assert.equal(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('failed post-commit audit preserves the real commit and reports blocked acceptance', async (t) => {
    const root = fixture();
    try {
        auditFixture(t, root, 'PASS', 'BLOCKED');
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: preserve failed acceptance'], { cwd: root }), /Post-commit task audit failed/);
        assert.match(runGit(root, ['log', '--format=%s', '-1']).stdout, /preserve failed acceptance/);
        assert.deepEqual(sourceAcceptanceEvents(root), []);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native commit rejects a pre-commit hook changing accepted content before publishing HEAD', async (t) => {
    const root = fixture();
    try {
        auditFixture(t, root);
        installHook(root, 'pre-commit', "printf 'unreviewed hook content\\n' > accepted.txt\ngit add -- accepted.txt");
        const head = runGit(root, ['rev-parse', 'HEAD']).stdout;
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: hook mutation'], { cwd: root }), /hook|accepted|readiness/i);
        assert.equal(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
        assert.equal(runGit(root, ['diff', '--cached', '--name-only']).stdout.trim(), 'accepted.txt');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native commit rejects a pre-commit hook changing unrelated scope before publishing HEAD', async (t) => {
    const root = fixture();
    try {
        auditFixture(t, root);
        installHook(root, 'pre-commit', "printf 'unreviewed hook content\\n' > unrelated.txt\ngit add -- unrelated.txt");
        const head = runGit(root, ['rev-parse', 'HEAD']).stdout;
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: hook mutation'], { cwd: root }), /hook|accepted|readiness/i);
        assert.equal(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
        assert.equal(runGit(root, ['diff', '--cached', '--name-only']).stdout.trim(), 'accepted.txt');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native commit runs all configured commit hooks and preserves message edits', async (t) => {
    const root = fixture();
    try {
        auditFixture(t, root);
        for (const hook of ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit']) {
            const messageCheck = hook === 'prepare-commit-msg' ? '[ "$2" = message ] || exit 4\n' : '';
            const messageEdit = hook === 'commit-msg' ? 'printf "test: message normalized by hook\\n" > "$1"\n' : '';
            installHook(root, hook, `[ "$GIT_EDITOR" = : ] || exit 3\n${messageCheck}${messageEdit}printf '${hook}\\n' >> hook-order.log`);
        }
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: original message'], { cwd: root }), 0);
        assert.equal(fs.readFileSync(path.join(root, 'hook-order.log'), 'utf8'), 'pre-commit\nprepare-commit-msg\ncommit-msg\npost-commit\n');
        assert.equal(runGit(root, ['log', '--format=%s', '-1']).stdout.trim(), 'test: message normalized by hook');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

function failedSubprocessFixture(t: TestContext, failure: 'nonzero' | 'timeout' | 'throw') {
    const root = fixture();
    const evidence = auditFixture(t, root);
    const head = runGit(root, ['rev-parse', 'HEAD']).stdout;
    const originalSpawn = subprocessApi.spawnStreamed;
    t.mock.method(subprocessApi, 'spawnStreamed', async (...args: Parameters<typeof originalSpawn>) => {
        const result = await originalSpawn(...args);
        if (runGit(root, ['rev-parse', 'HEAD']).stdout === head) return result;
        if (failure === 'throw') throw new Error('post-commit subprocess failure');
        return { ...result, exitCode: 3, timedOut: failure === 'timeout' };
    });
    return { root, head, evidence };
}

test('native commit audits a real commit after failed subprocess nonzero', async (t) => {
    const { root, head, evidence } = failedSubprocessFixture(t, 'nonzero');
    try {
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: audit after failure'], { cwd: root }), 3);
        assert.notEqual(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
        assert.equal(evidence.audit.mock.callCount(), 2);
        assert.equal(evidence.synchronize.mock.callCount(), 1);
        assert.deepEqual(sourceAcceptanceEvents(root), []);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native commit audits a real commit after failed subprocess timeout', async (t) => {
    const { root, head, evidence } = failedSubprocessFixture(t, 'timeout');
    try {
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: audit after failure'], { cwd: root }), 3);
        assert.notEqual(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
        assert.equal(evidence.audit.mock.callCount(), 2);
        assert.equal(evidence.synchronize.mock.callCount(), 1);
        assert.deepEqual(sourceAcceptanceEvents(root), []);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native commit audits a real commit after failed subprocess throw', async (t) => {
    const { root, head, evidence } = failedSubprocessFixture(t, 'throw');
    try {
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: audit after failure'], { cwd: root }), /subprocess failure/);
        assert.notEqual(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
        assert.equal(evidence.audit.mock.callCount(), 2);
        assert.equal(evidence.synchronize.mock.callCount(), 1);
        assert.deepEqual(sourceAcceptanceEvents(root), []);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native commit preserves configured signing and fails before publishing when signing is unavailable', async (t) => {
    const root = fixture();
    try {
        auditFixture(t, root);
        runGit(root, ['config', 'commit.gpgSign', 'true']);
        runGit(root, ['config', 'gpg.program', path.join(root, 'missing-signing-program')]);
        const head = runGit(root, ['rev-parse', 'HEAD']).stdout;
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: required signing'], { cwd: root }), /gpg|sign/i);
        assert.equal(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native commit rejects inherited Git index overrides', async (t) => {
    const root = fixture();
    const previous = process.env.GIT_INDEX_FILE;
    try {
        auditFixture(t, root);
        process.env.GIT_INDEX_FILE = path.join(root, 'foreign.index');
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: foreign index'], { cwd: root }), /inherited Git/);
    } finally {
        if (previous === undefined) delete process.env.GIT_INDEX_FILE; else process.env.GIT_INDEX_FILE = previous;
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('native commit rejects index replacement during audit before Git launch', async (t) => {
    const root = fixture();
    try {
        t.mock.method(auditApi, 'buildTaskAuditSummary', () => {
            fs.writeFileSync(path.join(root, 'accepted.txt'), 'changed after approval\n');
            runGit(root, ['add', 'accepted.txt']);
            return { status: 'PASS', integrity_status: 'PASS', final_closeout: { implementation_summary: { changed_files: ['accepted.txt'],
                scope_content_sha256: buildScopeContentFingerprint(root, 'explicit_changed_files', ['accepted.txt']) } } };
        });
        const head = runGit(root, ['rev-parse', 'HEAD']).stdout;
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: raced index'], { cwd: root }), /readiness changed/);
        assert.equal(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native commit rejects a preexisting staged blob that differs from accepted working content', async (t) => {
    const root = fixture();
    try {
        fs.writeFileSync(path.join(root, 'accepted.txt'), 'reviewed newer working content\n');
        auditFixture(t, root);
        const head = runGit(root, ['rev-parse', 'HEAD']).stdout;
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: stale staged blob'], { cwd: root }), /staged content differs/);
        assert.equal(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native commit rejects restored unaccepted working content after the audit', async (t) => {
    const root = fixture();
    try {
        fs.writeFileSync(path.join(root, 'accepted.txt'), 'reviewed newer working content\n');
        const acceptedHash = buildScopeContentFingerprint(root, 'explicit_changed_files', ['accepted.txt']);
        t.mock.method(auditApi, 'buildTaskAuditSummary', () => {
            fs.writeFileSync(path.join(root, 'accepted.txt'), 'accepted task content\n');
            return { status: 'PASS', integrity_status: 'PASS', final_closeout: { implementation_summary: {
                changed_files: ['accepted.txt'], scope_content_sha256: acceptedHash } } };
        });
        const head = runGit(root, ['rev-parse', 'HEAD']).stdout;
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: restored unaccepted blob'], { cwd: root }), /captured content differs/);
        assert.equal(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native working-tree commit rejects unaudited staged-only executable mode changes', async (t) => {
    const root = fixture();
    try {
        runGit(root, ['config', 'core.filemode', 'false']);
        runGit(root, ['update-index', '--chmod=+x', 'accepted.txt']);
        auditFixture(t, root);
        const head = runGit(root, ['rev-parse', 'HEAD']).stdout;
        await assert.rejects(() => runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: changed staged mode'], { cwd: root }), /staged mode differs/);
        assert.equal(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native commit preserves Git EOL normalization of authenticated working bytes', async (t) => {
    const root = fixture();
    try {
        runGit(root, ['config', 'core.autocrlf', 'true']);
        fs.writeFileSync(path.join(root, 'accepted.txt'), 'accepted task content\r\n');
        runGit(root, ['add', 'accepted.txt']);
        auditFixture(t, root);
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: accepted EOL normalization'], { cwd: root }), 0);
        assert.equal(runGit(root, ['show', 'HEAD:accepted.txt']).stdout, 'accepted task content\n');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native staged validation preserves accepted blob identity when working content differs', async (t) => {
    const root = fixture();
    try {
        fs.writeFileSync(path.join(root, 'accepted.txt'), 'unaccepted unstaged changes\n');
        auditFixture(t, root, 'PASS', 'PASS', true);
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'test: accepted staged scope'], { cwd: root }), 0);
        assert.equal(runGit(root, ['show', 'HEAD:accepted.txt']).stdout, 'accepted task content\n');
        assert.equal(fs.readFileSync(path.join(root, 'accepted.txt'), 'utf8'), 'unaccepted unstaged changes\n');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('native surfaces advertise task-bound commit authority and no repeated confirmation', () => {
    for (const text of [getNodeHumanCommitCommand(), buildCommitGuardManagedBlock(), buildGateHelpText('human-commit', path.resolve('.'))]) {
        assert.match(text, /human-commit.*--task-id/);
        assert.match(text, /--message/);
    }
});

test('legacy timestamp arguments cannot forge fresh confirmation', async () => {
    await assert.rejects(() => runHumanCommitCommand(['--operator-confirmed', 'yes', '--operator-confirmed-at-utc', 'not-a-time', '-m', 'test: invalid']), /valid ISO-8601/);
    await assert.rejects(() => runHumanCommitCommand(['--operator-confirmed', 'yes', '--operator-confirmed-at-utc', new Date(Date.now() - OPERATOR_CONFIRMATION_MAX_AGE_MS - 60_000).toISOString(), '-m', 'test: stale']), /confirmation is stale/);
});


test('G1 human-commit rejects staged installed bundle files despite explicit approval', async t => {
    const root = fixture();
    try {
        const file = 'garda-agent-orchestrator/dist/formatter.js';
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), 'patched');
        runGit(root, ['add', '-f', file]);
        auditFixture(t, root);
        await assert.rejects(runHumanCommitCommand(['--task-id', TASK_ID, '-m', 'patch',
            '--operator-confirmed', 'yes', '--operator-confirmed-at-utc', new Date().toISOString()], { cwd: root }),
        /Installed Garda bundle cannot be committed/);

    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});


test('G1 installed commit hook rejects bundle staging even with GARDA_ALLOW_COMMIT=1', t => {
    const root = fixture();
    try {
        const file = 'garda-agent-orchestrator/dist/formatter.js';
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), 'patched'); runGit(root, ['add', '-f', file]);
        const hook = path.join(root, '.git/hooks/pre-commit');
        fs.writeFileSync(hook, '#!/usr/bin/env bash\n' + buildCommitGuardManagedBlock() + '\n'); fs.chmodSync(hook, 0o755);
        const previous = process.env.GARDA_ALLOW_COMMIT;
        process.env.GARDA_ALLOW_COMMIT = '1';
        try {
            assert.throws(() => runGit(root, ['commit', '-m', 'direct bundle patch']), /installed Garda bundle files cannot be committed/);
            runGit(root, ['reset', '--', file]);
            const objectId = runGit(root, ['hash-object', '-w', '--', file]).stdout.trim();
            runGit(root, ['update-index', '--add', '--cacheinfo', '100644', objectId, 'GARDA-AGENT-ORCHESTRATOR/dist/formatter.js']);
            assert.throws(() => runGit(root, ['commit', '-m', 'case-alias bundle patch']), /installed Garda bundle files cannot be committed/);
            runGit(root, ['update-index', '--force-remove', 'GARDA-AGENT-ORCHESTRATOR/dist/formatter.js']);
            runGit(root, ['update-index', '--add', '--cacheinfo', '120000', objectId, 'garda-agent-orchestrator']);
            assert.throws(() => runGit(root, ['commit', '-m', 'replace bundle root with symlink']), /installed Garda bundle files cannot be committed/);


            fs.writeFileSync(path.join(root, 'package.json'), '{"name":"garda-agent-orchestrator"}');
            runGit(root, ['add', 'package.json']);
            assert.doesNotThrow(() => runGit(root, ['commit', '-m', 'source checkout development']));
        } finally { if (previous === undefined) delete process.env.GARDA_ALLOW_COMMIT; else process.env.GARDA_ALLOW_COMMIT = previous; }
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});


test('G1 installed guards accept untracking bundle files but reject removals mixed with bundle changes', () => {
    const root = fixture();
    const previous = process.env.GARDA_ALLOW_COMMIT;
    try {
        const files = ['garda-agent-orchestrator/dist/formatter.js', 'garda-agent-orchestrator/src/core/formatter.ts'];
        for (const file of files) {
            fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), 'preserve bundle');
        }
        runGit(root, ['add', '-f', ...files]); runGit(root, ['commit', '-m', 'historical tracked bundle fixture']);
        const hook = path.join(root, '.git/hooks/pre-commit');
        fs.writeFileSync(hook, '#!/usr/bin/env bash\n' + buildCommitGuardManagedBlock() + '\n'); fs.chmodSync(hook, 0o755);
        process.env.GARDA_ALLOW_COMMIT = '1';

        // The removal sorts first, so a guard that stopped at the first filtered entry would miss the later change.
        runGit(root, ['rm', '--cached', '--', files[0]]);
        fs.writeFileSync(path.join(root, files[1]), 'patched bundle'); runGit(root, ['add', '-f', files[1]]);
        assert.throws(() => assertNoStagedInstalledBundle(root), /Installed Garda bundle cannot be committed: garda-agent-orchestrator\/src\/core\/formatter\.ts/);
        assert.throws(() => runGit(root, ['commit', '-m', 'untrack and patch bundle']), /installed Garda bundle files cannot be committed/);

        runGit(root, ['reset', '-q', '--', files[1]]);
        const objectId = runGit(root, ['hash-object', '-w', '--', files[1]]).stdout.trim();
        runGit(root, ['update-index', '--cacheinfo', '120000', objectId, files[1]]);
        assert.throws(() => assertNoStagedInstalledBundle(root), /Installed Garda bundle cannot be committed: garda-agent-orchestrator\/src\/core\/formatter\.ts/);
        assert.throws(() => runGit(root, ['commit', '-m', 'untrack and replace bundle file with symlink']), /installed Garda bundle files cannot be committed/);

        runGit(root, ['reset', '-q', '--', files[1]]);
        runGit(root, ['rm', '-r', '--cached', '--', ':(top,icase)garda-agent-orchestrator']);
        assert.doesNotThrow(() => assertNoStagedInstalledBundle(root));
        assert.doesNotThrow(() => runGit(root, ['commit', '-m', 'untrack installed bundle']));
        assert.equal(runGit(root, ['ls-files', '--', 'garda-agent-orchestrator/']).stdout.trim(), '');
        assert.equal(fs.readFileSync(path.join(root, files[0]), 'utf8'), 'preserve bundle');
        assert.equal(fs.readFileSync(path.join(root, files[1]), 'utf8'), 'patched bundle');
    } finally {
        if (previous === undefined) delete process.env.GARDA_ALLOW_COMMIT; else process.env.GARDA_ALLOW_COMMIT = previous;
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('confirmation-boundary ON revocation cannot fall back to supplied fresh confirmation', async (t) => {
    const root = fixture();
    try {
        auditFixture(t, root);
        installHook(root, 'pre-commit', 'printf \'{"local_commit":{"enabled":false}}\\n\' > garda-agent-orchestrator/live/config/workflow-config.json');
        const head = runGit(root, ['rev-parse', 'HEAD']).stdout;
        await assert.rejects(runHumanCommitCommand(['--task-id', TASK_ID, '--operator-confirmed', 'yes',
            '--operator-confirmed-at-utc', new Date().toISOString(), '--message', 'test: no fallback'], { cwd: root }), /readiness changed/u);
        assert.equal(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('confirmation-boundary OFF expires after hooks before commit publication', async (t) => {
    const root = fixture(false);
    const start = Date.now();
    try {
        auditFixture(t, root);
        const marker = path.join(root, '.git/confirmation-expired');
        installHook(root, 'pre-commit', 'printf expired > .git/confirmation-expired');
        t.mock.method(Date, 'now', () => fs.existsSync(marker) ? start + OPERATOR_CONFIRMATION_MAX_AGE_MS + 60000 : start);
        const head = runGit(root, ['rev-parse', 'HEAD']).stdout;
        await assert.rejects(runHumanCommitCommand(['--task-id', TASK_ID, '--operator-confirmed', 'yes',
            '--operator-confirmed-at-utc', new Date(start).toISOString(), '--message', 'test: expired before commit'], { cwd: root }), /readiness changed/u);
        assert.equal(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('confirmation-boundary OFF expiry at acceptance append preserves HEAD without accepted proof', async (t) => {
    const root = fixture(false);
    const start = Date.now();
    const append = taskEventsApi.appendMandatoryTaskEvent;
    let expired = false;
    try {
        auditFixture(t, root);
        t.mock.method(Date, 'now', () => expired ? start + OPERATOR_CONFIRMATION_MAX_AGE_MS + 60000 : start);
        t.mock.method(taskEventsApi, 'appendMandatoryTaskEvent', (...args: Parameters<typeof append>) => {
            if (args[2] === 'TASK_SOURCE_COMMIT_ACCEPTED') expired = true;
            return append(...args);
        });
        await assert.rejects(runHumanCommitCommand(['--task-id', TASK_ID, '--operator-confirmed', 'yes',
            '--operator-confirmed-at-utc', new Date(start).toISOString(), '--message', 'test: expired acceptance'], { cwd: root }), /authority changed/u);
        assert.match(runGit(root, ['log', '-1', '--format=%s']).stdout, /expired acceptance/u);
        assert.deepEqual(sourceAcceptanceEvents(root), []);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('confirmation-boundary OFF rejects a replaced private-key parent before Git publication', async (t) => {
    const root = fixture(false);
    const open = filesystemApi.openSync;
    let replaced = false;
    try {
        auditFixture(t, root);
        t.mock.method(filesystemApi, 'openSync', (file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
            if (!replaced && flags === 'wx+' && String(file).startsWith(path.join(root, '.git'))) {
                replaced = true;
                const parent = path.dirname(String(file));
                fs.renameSync(parent, parent + '.replaced');
                fs.mkdirSync(parent);
            }
            return open(file, flags, mode);
        });
        const head = runGit(root, ['rev-parse', 'HEAD']).stdout;
        await assert.rejects(runHumanCommitCommand(['--task-id', TASK_ID, '--operator-confirmed', 'yes',
            '--operator-confirmed-at-utc', new Date().toISOString(), '--message', 'test: replaced key parent'], { cwd: root }), /identity changed/u);
        assert.equal(replaced, true);
        assert.equal(runGit(root, ['rev-parse', 'HEAD']).stdout, head);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('confirmation-boundary OFF reuses a stable concurrent key without overwriting it', async (t) => {
    const root = fixture(false);
    const open = filesystemApi.openSync;
    let keyPath = '';
    const expected = 'ab'.repeat(32) + '\n';
    try {
        auditFixture(t, root);
        t.mock.method(filesystemApi, 'openSync', (file: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
            if (!keyPath && flags === 'wx+' && String(file).startsWith(path.join(root, '.git'))) {
                keyPath = String(file);
                fs.writeFileSync(file, expected, { flag: 'wx', mode: 0o600 });
            }
            return open(file, flags, mode);
        });
        assert.equal(await runHumanCommitCommand(['--task-id', TASK_ID, '--operator-confirmed', 'yes',
            '--operator-confirmed-at-utc', new Date().toISOString(), '--message', 'test: reuse concurrent key'], { cwd: root }), 0);
        assert.ok(keyPath);
        assert.equal(fs.readFileSync(keyPath, 'utf8'), expected);
        assert.equal(sourceAcceptanceEvents(root).length, 1);
    } finally { t.mock.restoreAll(); fs.rmSync(root, { recursive: true, force: true }); }
});
