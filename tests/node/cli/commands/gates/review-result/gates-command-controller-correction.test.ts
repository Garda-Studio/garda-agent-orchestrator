import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { it } from 'node:test';
import * as gateReviewHandlers from '../../../../../../src/cli/commands/gate-review-handlers';
import { readReviewOutputCorrectionArtifact } from '../../../../../../src/gates/review/review-output-correction';
import {
    createTempRepo, seedPromptBoundReviewFixture, prepareReviewerLaunchForTest,
    recordReviewerDelegationStartedForTest, launchArtifactInputArgsForTest,
    runCliWithCapturedOutput, readTaskTimelineEvents
} from '../review-launch/gates-command-review-launch-fixtures';
import { buildNoFindingsJsonReviewReport } from './gates-command-review-result-fixtures';

it('preserves the attested controller invocation when a Codex report requires correction', async () => {
    const repoRoot = createTempRepo();
    const taskId = 'T-CONTROLLER-CORRECTION';
    // These launches are isolated CLI fixtures, never production review evidence.
    const controllerId = '/root/unit-controller-correction';
    try {
        const fixture = await seedPromptBoundReviewFixture({ repoRoot, taskId, provider: 'Codex' });
        const { launchArtifactPath, reviewerIdentity } = fixture;
        await prepareReviewerLaunchForTest({ repoRoot, taskId, reviewerIdentity, launchArtifactPath });
        await recordReviewerDelegationStartedForTest({
            repoRoot, taskId, reviewerIdentity, launchArtifactPath,
            controllerInvocationId: controllerId, attestationSource: 'collaboration.spawn_agent'
        });
        const prepared = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        const outputPath = String(prepared.review_output_path);
        assert.ok(path.isAbsolute(outputPath));
        const report = buildNoFindingsJsonReviewReport(fixture.reviewContextPath, taskId);
        report.unexpected = true;
        const rejectedBytes = `${JSON.stringify(report, null, 2)}\n`;
        fs.writeFileSync(outputPath, rejectedBytes, 'utf8');
        const complete = await runCliWithCapturedOutput([
            'gate', 'complete-reviewer-launch', '--task-id', taskId, '--review-type', 'code',
            '--repo-root', repoRoot, '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', reviewerIdentity, '--reviewer-launch-artifact-path', launchArtifactPath,
            '--controller-invocation-id', controllerId, '--attestation-source', 'collaboration.spawn_agent',
            ...launchArtifactInputArgsForTest(launchArtifactPath), '--fork-context', 'false', '--record-invocation'
        ], { cwd: repoRoot });
        assert.equal(complete.exitCode, 0, complete.errors.join('\n'));
        const launch = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        assert.equal(launch.controller_invocation_id, controllerId);
        assert.equal(launch.provider_invocation_id, undefined);
        const invocation = [...readTaskTimelineEvents(repoRoot, taskId)]
            .reverse().find((event) => event.event_type === 'REVIEWER_INVOCATION_ATTESTED');
        assert.equal((invocation?.details as Record<string, unknown>).provider_invocation_id, controllerId);
        const rejected = await runCliWithCapturedOutput([
            'gate', 'record-review-result', '--task-id', taskId, '--review-type', 'code',
            '--preflight-path', fixture.preflightPath, '--review-output-path', outputPath,
            '--repo-root', repoRoot, '--reviewer-execution-mode', 'delegated_subagent',
            '--reviewer-identity', reviewerIdentity
        ], { cwd: repoRoot });
        assert.notEqual(rejected.exitCode, 0);
        const correction = readReviewOutputCorrectionArtifact(
            path.join(fixture.reviewsRoot, `${taskId}-code-output-correction.json`)
        );
        assert.ok(correction.artifact, [...rejected.errors, ...rejected.logs].join('\n'));
        assert.deepEqual(correction.violations, []);
        assert.equal(correction.artifact?.transport_binding?.provider_invocation_id, controllerId);
        assert.equal(correction.artifact?.transport_binding?.session_availability, 'pending');
        assert.equal(correction.artifact?.recovery.selected_transport, 'live_reviewer_continuation');
        assert.equal(correction.artifact?.recovery.available_transports.includes('live_reviewer_continuation'), true);
        assert.equal(fs.readFileSync(outputPath, 'utf8'), rejectedBytes);
        assert.equal(fs.existsSync(path.join(fixture.reviewsRoot, `${taskId}-code-receipt.json`)), false);
        fs.writeFileSync(outputPath, JSON.stringify(buildNoFindingsJsonReviewReport(fixture.reviewContextPath, taskId)));
        const check = await runCliWithCapturedOutput(['gate', 'record-review-result', '--check-only', '--task-id', taskId,
            '--review-type', 'code', '--review-output-path', outputPath, '--repo-root', repoRoot], { cwd: repoRoot });
        assert.equal(check.exitCode, 0, check.errors.join('\n'));
    } finally {
        fs.rmSync(repoRoot, { recursive: true, force: true });
    }
});

it('lets the launching agent check and correct a returned draft before completing the launch, then records it normally', async (t) => {
    const repoRoot = createTempRepo(t);
    const taskId = 'T-CALLER-CHECK';
    const providerInvocationId = 'provider-caller-check';
    const fixture = await seedPromptBoundReviewFixture({ repoRoot, taskId, provider: 'Claude' });
    const { launchArtifactPath, reviewerIdentity } = fixture;
    await prepareReviewerLaunchForTest({ repoRoot, taskId, reviewerIdentity, launchArtifactPath });
    await recordReviewerDelegationStartedForTest({ repoRoot, taskId, reviewerIdentity, launchArtifactPath,
        providerInvocationId, attestationSource: 'provider.spawn_agent' });
    const launchBytes = fs.readFileSync(launchArtifactPath);
    const outputPath = String((JSON.parse(launchBytes.toString('utf8')) as Record<string, unknown>).review_output_path);
    const eventsBefore = JSON.stringify(readTaskTimelineEvents(repoRoot, taskId));
    const checkArgs = ['gate', 'record-review-result', '--check-only', '--task-id', taskId, '--review-type', 'code',
        '--review-context-path', fixture.reviewContextPath, '--review-output-path', outputPath, '--repo-root', repoRoot];

    // The reviewer could not run the check itself; the caller saves its returned JSON unchanged and checks it.
    const report = buildNoFindingsJsonReviewReport(fixture.reviewContextPath, taskId);
    report.unexpected = true;
    fs.writeFileSync(outputPath, JSON.stringify(report));
    const rejected = await runCliWithCapturedOutput(checkArgs, { cwd: repoRoot });
    assert.notEqual(rejected.exitCode, 0);
    assert.match(rejected.errors.join('\n'), /unknown field 'unexpected'/u);
    // The same reviewer returns a corrected object for the diagnostics.
    delete report.unexpected;
    fs.writeFileSync(outputPath, JSON.stringify(report));
    const passed = await runCliWithCapturedOutput(checkArgs, { cwd: repoRoot });
    assert.equal(passed.exitCode, 0, passed.errors.join('\n'));
    assert.deepEqual(fs.readFileSync(launchArtifactPath), launchBytes, 'check-only must not consume or change the launch');
    assert.equal(JSON.stringify(readTaskTimelineEvents(repoRoot, taskId)), eventsBefore, 'check-only must not append task events');

    const complete = await runCliWithCapturedOutput([
        'gate', 'complete-reviewer-launch', '--task-id', taskId, '--review-type', 'code',
        '--repo-root', repoRoot, '--reviewer-execution-mode', 'delegated_subagent',
        '--reviewer-identity', reviewerIdentity, '--reviewer-launch-artifact-path', launchArtifactPath,
        '--provider-invocation-id', providerInvocationId, '--attestation-source', 'provider.spawn_agent',
        ...launchArtifactInputArgsForTest(launchArtifactPath), '--fork-context', 'false', '--record-invocation'
    ], { cwd: repoRoot });
    assert.equal(complete.exitCode, 0, complete.errors.join('\n'));
    const recorded = await runCliWithCapturedOutput([
        'gate', 'record-review-result', '--task-id', taskId, '--review-type', 'code',
        '--preflight-path', fixture.preflightPath, '--review-output-path', outputPath,
        '--repo-root', repoRoot, '--reviewer-execution-mode', 'delegated_subagent',
        '--reviewer-identity', reviewerIdentity
    ], { cwd: repoRoot });
    assert.equal(recorded.exitCode, 0, [...recorded.errors, ...recorded.logs].join('\n'));
    assert.equal(fs.existsSync(path.join(fixture.reviewsRoot, `${taskId}-code-receipt.json`)), true);
    assert.equal(fs.existsSync(path.join(fixture.reviewsRoot, `${taskId}-code-output-correction.json`)), false);
    assert.deepEqual(readTaskTimelineEvents(repoRoot, taskId)
        .filter((event) => String(event.event_type).startsWith('REVIEW_OUTPUT_CORRECTION')), []);
});

it('checks a reviewer draft without writing evidence or changing any task files', async () => {
    const repoRoot = createTempRepo();
    const taskId = 'T-SELF-CHECK';
    try {
        const fixture = await seedPromptBoundReviewFixture({ repoRoot, taskId, provider: 'Claude' });
        const { launchArtifactPath, reviewerIdentity } = fixture;
        await prepareReviewerLaunchForTest({ repoRoot, taskId, reviewerIdentity, launchArtifactPath });
        await recordReviewerDelegationStartedForTest({ repoRoot, taskId, reviewerIdentity, launchArtifactPath,
            providerInvocationId: 'provider-self-check', attestationSource: 'provider.spawn_agent' });
        const launch = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        const outputPath = String(launch.review_output_path);
        const report = buildNoFindingsJsonReviewReport(fixture.reviewContextPath, taskId);
        const args = ['gate', 'record-review-result', '--check-only', '--task-id', taskId, '--review-type', 'code',
            '--review-output-path', outputPath, '--repo-root', repoRoot];
        const snapshot = (directory: string): string[] => fs.readdirSync(directory, { withFileTypes: true })
            .flatMap(entry => entry.isDirectory() ? snapshot(path.join(directory, entry.name))
                : [path.relative(repoRoot, path.join(directory, entry.name)) + ':' +
                    fs.readFileSync(path.join(directory, entry.name)).toString('base64')]).sort();
        fs.writeFileSync(outputPath, '{ malformed json');
        const beforeMalformed = snapshot(repoRoot);
        const malformed = await runCliWithCapturedOutput(args, { cwd: repoRoot });
        assert.notEqual(malformed.exitCode, 0);
        assert.match(malformed.errors.join('\n'), /Invalid JSON:/u);
        assert.deepEqual(snapshot(repoRoot), beforeMalformed);
        report.unexpected = true;
        fs.writeFileSync(outputPath, JSON.stringify(report));
        const beforeInvalid = snapshot(repoRoot);
        const invalid = await runCliWithCapturedOutput(args, { cwd: repoRoot });
        assert.notEqual(invalid.exitCode, 0);
        assert.match(invalid.errors.join('\n'), /unknown field 'unexpected'/u);
        assert.deepEqual(snapshot(repoRoot), beforeInvalid);
        delete report.unexpected;
        report.tree_state_sha256 = 'a'.repeat(64);
        fs.writeFileSync(outputPath, JSON.stringify(report));
        const beforeWrongBinding = snapshot(repoRoot);
        const wrongBinding = await runCliWithCapturedOutput(args, { cwd: repoRoot });
        assert.notEqual(wrongBinding.exitCode, 0);
        assert.match(wrongBinding.errors.join('\n'), /tree_state_sha256/iu);
        assert.deepEqual(snapshot(repoRoot), beforeWrongBinding);
        report.tree_state_sha256 = buildNoFindingsJsonReviewReport(fixture.reviewContextPath, taskId).tree_state_sha256;
        fs.writeFileSync(outputPath, JSON.stringify(report));
        const beforeValid = snapshot(repoRoot);
        const valid = await runCliWithCapturedOutput(args, { cwd: repoRoot });
        assert.equal(valid.exitCode, 0, valid.errors.join('\n'));
        assert.match(valid.logs.join('\n'), /REVIEW_OUTPUT_SELF_CHECK_PASSED/u);
        assert.deepEqual(snapshot(repoRoot), beforeValid);
    } finally {
        fs.rmSync(repoRoot, { recursive: true, force: true });
    }
});

it('self-checks a custom launch path before and after resolving its planned reviewer identity', async () => {
    const repoRoot = createTempRepo();
    const taskId = 'T-SELF-CHECK-CUSTOM';
    const plannedIdentity = `agent:pending:${taskId}-code`;
    try {
        const fixture = await seedPromptBoundReviewFixture({ repoRoot, taskId, provider: 'Claude', reviewerIdentity: plannedIdentity });
        const launchArtifactPath = path.join(path.dirname(fixture.launchArtifactPath), 'custom-reviewer-launch.json');
        await prepareReviewerLaunchForTest({ repoRoot, taskId, reviewerIdentity: plannedIdentity, launchArtifactPath });
        const launch = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
        const outputPath = String(launch.review_output_path);
        fs.writeFileSync(outputPath, JSON.stringify(buildNoFindingsJsonReviewReport(fixture.reviewContextPath, taskId)));
        const args = ['gate', 'record-review-result', '--check-only', '--task-id', taskId, '--review-type', 'code',
            '--review-output-path', outputPath, '--repo-root', repoRoot];
        const prepared = await runCliWithCapturedOutput(args, { cwd: repoRoot });
        assert.equal(prepared.exitCode, 0, prepared.errors.join('\n'));
        await recordReviewerDelegationStartedForTest({ repoRoot, taskId, reviewerIdentity: 'agent:resolved-reviewer',
            launchArtifactPath, providerInvocationId: 'custom-provider-invocation', attestationSource: 'provider.spawn_agent' });
        const started = await runCliWithCapturedOutput(args, { cwd: repoRoot });
        assert.equal(started.exitCode, 0, started.errors.join('\n'));
    } finally {
        fs.rmSync(repoRoot, { recursive: true, force: true });
    }
});

it('self-checks piped JSON without writing any repository or runtime state after launch completion', async (t) => {
    const repoRoot = createTempRepo(t);
    const taskId = 'T-STDIN-SELF-CHECK';
    const controllerId = '/root/unit-stdin-self-check';
    const fixture = await seedPromptBoundReviewFixture({ repoRoot, taskId, provider: 'Codex' });
    const { launchArtifactPath, reviewerIdentity } = fixture;
    await prepareReviewerLaunchForTest({ repoRoot, taskId, reviewerIdentity, launchArtifactPath });
    await recordReviewerDelegationStartedForTest({ repoRoot, taskId, reviewerIdentity, launchArtifactPath,
        controllerInvocationId: controllerId, attestationSource: 'collaboration.spawn_agent' });
    const commonArgs = ['--task-id', taskId, '--review-type', 'code', '--repo-root', repoRoot];
    const complete = await runCliWithCapturedOutput([
        'gate', 'complete-reviewer-launch', ...commonArgs,
        '--reviewer-execution-mode', 'delegated_subagent', '--reviewer-identity', reviewerIdentity,
        '--reviewer-launch-artifact-path', launchArtifactPath, '--controller-invocation-id', controllerId,
        '--attestation-source', 'collaboration.spawn_agent', ...launchArtifactInputArgsForTest(launchArtifactPath),
        '--fork-context', 'false', '--record-invocation'
    ], { cwd: repoRoot });
    assert.equal(complete.exitCode, 0, complete.errors.join('\n'));

    const handlers = gateReviewHandlers as { readReviewOutputFromStdin: () => Promise<string> };
    const originalReader = handlers.readReviewOutputFromStdin;
    t.after(() => { handlers.readReviewOutputFromStdin = originalReader; });
    const report = buildNoFindingsJsonReviewReport(fixture.reviewContextPath, taskId);
    handlers.readReviewOutputFromStdin = async () => JSON.stringify(report);
    const wrongPath = path.join(repoRoot, 'unbound-review.json');
    fs.writeFileSync(wrongPath, JSON.stringify(report));
    const snapshot = () => fs.readdirSync(repoRoot, { recursive: true, withFileTypes: true }).map(entry => {
        const filePath = path.join(entry.parentPath, entry.name);
        const stat = fs.lstatSync(filePath);
        return [path.relative(repoRoot, filePath), stat.mtimeMs, stat.ctimeMs,
            stat.isFile() ? fs.readFileSync(filePath).toString('base64') : null];
    }).sort(([left], [right]) => String(left).localeCompare(String(right)));
    const before = snapshot();

    const checkArgs = ['gate', 'record-review-result', '--check-only', ...commonArgs];
    const check = await runCliWithCapturedOutput([...checkArgs, '--review-output-stdin'], { cwd: repoRoot });
    assert.equal(check.exitCode, 0, check.errors.join('\n'));
    assert.match(check.logs.join('\n'), /REVIEW_OUTPUT_SELF_CHECK_PASSED/u);
    assert.deepEqual(snapshot(), before);

    report.unexpected = true;
    const invalid = await runCliWithCapturedOutput([...checkArgs, '--review-output-stdin'], { cwd: repoRoot });
    assert.notEqual(invalid.exitCode, 0);
    assert.match(invalid.errors.join('\n'), /unknown field 'unexpected'/u);
    assert.deepEqual(snapshot(), before);

    const unbound = await runCliWithCapturedOutput([...checkArgs, '--review-output-path', wrongPath], { cwd: repoRoot });
    assert.notEqual(unbound.exitCode, 0);
    assert.match(unbound.errors.join('\n'), /intact, unconsumed completed launch/u);
    assert.deepEqual(snapshot(), before);
});

it('self-checks a legacy-only review context without creating the canonical copy', async (t) => {
    const repoRoot = createTempRepo(t);
    const taskId = 'T-LEGACY-SELF-CHECK';
    const fixture = await seedPromptBoundReviewFixture({ repoRoot, taskId, provider: 'Claude' });
    const { launchArtifactPath, reviewerIdentity } = fixture;
    await prepareReviewerLaunchForTest({ repoRoot, taskId, reviewerIdentity, launchArtifactPath });
    const launch = JSON.parse(fs.readFileSync(launchArtifactPath, 'utf8')) as Record<string, unknown>;
    const outputPath = String(launch.review_output_path);
    fs.writeFileSync(outputPath, JSON.stringify(buildNoFindingsJsonReviewReport(fixture.reviewContextPath, taskId)));
    // An upgraded project that still holds only the legacy <task>-<lane>-context.json.
    const legacyContextPath = path.join(fixture.reviewsRoot, `${taskId}-code-context.json`);
    fs.renameSync(fixture.reviewContextPath, legacyContextPath);
    const snapshot = () => fs.readdirSync(repoRoot, { recursive: true, withFileTypes: true }).map(entry => {
        const filePath = path.join(entry.parentPath, entry.name);
        const stat = fs.lstatSync(filePath);
        return [path.relative(repoRoot, filePath), stat.mtimeMs,
            stat.isFile() ? fs.readFileSync(filePath).toString('base64') : null];
    }).sort(([left], [right]) => String(left).localeCompare(String(right)));
    const before = snapshot();
    const args = ['gate', 'record-review-result', '--check-only', '--task-id', taskId, '--review-type', 'code',
        '--review-output-path', outputPath, '--repo-root', repoRoot];
    for (const contextArgs of [[], ['--review-context-path', legacyContextPath], ['--review-context-path', fixture.reviewContextPath]]) {
        const check = await runCliWithCapturedOutput([...args, ...contextArgs], { cwd: repoRoot });
        assert.notEqual(check.exitCode, 0, contextArgs.join(' '));
        assert.match(check.errors.join('\n'), /Review context artifact not found: .*does not create the canonical copy/su);
        assert.equal(fs.existsSync(fixture.reviewContextPath), false);
        assert.deepEqual(snapshot(), before);
    }
});
