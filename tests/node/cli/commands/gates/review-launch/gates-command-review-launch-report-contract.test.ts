import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { it, type TestContext } from 'node:test';
import { splitCommandLine } from '../../../../../../src/core/command-line';
import {
    createTempRepo, prepareReviewerLaunchForTest, reviewerLaunchInputArtifactForTest,
    runCliWithCapturedOutput, seedPromptBoundReviewFixture
} from './gates-command-review-launch-fixtures';
import { readReviewerReportTemplate } from './reviewer-report-from-prompt';

async function checkReportFromPreparedPrompt(
    t: TestContext,
    taskCriterion?: string,
    reviewContextFileName?: string
): Promise<void> {
    const repoRoot = createTempRepo(t);
    const taskId = 'T-PROMPT-REPORT';
    const { launchArtifactPath, reviewerIdentity, reviewContextPath, reviewsRoot } = await seedPromptBoundReviewFixture({
        repoRoot, taskId, taskCriterion, reviewContextFileName
    });
    await prepareReviewerLaunchForTest({
        repoRoot, taskId, reviewerIdentity, launchArtifactPath,
        ...(reviewContextFileName ? { reviewContextPath } : {})
    });
    if (reviewContextFileName) {
        // The launch is bound to the custom context; no default context may satisfy the self-check.
        assert.equal(fs.existsSync(path.join(reviewsRoot, `${taskId}-code-review-context.json`)), false);
        assert.equal(fs.existsSync(path.join(reviewsRoot, `${taskId}-code-context.json`)), false);
    }
    const handoff = reviewerLaunchInputArtifactForTest(launchArtifactPath);
    const { copy_paste_reviewer_launch_prompt: prompt, copy_paste_reviewer_launch_prompt_sha256: promptSha256 }
        = JSON.parse(fs.readFileSync(handoff.path, 'utf8')) as {
        copy_paste_reviewer_launch_prompt: string;
        copy_paste_reviewer_launch_prompt_sha256: string;
    };
    const report = readReviewerReportTemplate(prompt);
    const notes = report.validation_notes as Array<{ note: string; evidence: Array<{ location: string; observation: string }> }>;
    const { entries } = report.coverage_ledger as { entries: Array<{ obligation_id: string; evidence: typeof notes[0]['evidence'] }> };
    if (taskCriterion) {
        assert.doesNotMatch(prompt, /Authorization: Bearer/u);
        assert.ok(entries.some(entry => entry.obligation_id === 'ACCEPTANCE-001'));
        assert.equal(promptSha256, createHash('sha256').update(prompt, 'utf8').digest('hex'));
    }
    notes[0].note = 'Inspected the changed constant and verified its new value is two.';
    for (const evidence of [
        ...notes[0].evidence,
        ...entries.flatMap(entry => entry.evidence)
    ]) {
        evidence.location = evidence.location.replace('<changed-file>', 'src/app.ts').replace('<line>', '1');
        evidence.observation = 'The changed source declares promptBoundValue with the value two.';
    }
    (report.reviewer_notes as string[]).length = 0;

    const outputPath = /^Write the draft review JSON to ReviewOutputPath when writable: (.+)$/mu.exec(prompt)?.[1];
    assert.ok(outputPath);
    fs.writeFileSync(outputPath, JSON.stringify(report));
    const command = /^Required last step, from the repository root: (.+)$/mu.exec(prompt)?.[1];
    assert.ok(command);
    const args = splitCommandLine(command).slice(2);
    assert.ok(args.includes('--check-only'));
    const result = await runCliWithCapturedOutput(args, { cwd: repoRoot });
    assert.equal(result.exitCode, 0, result.errors.join('\n'));
    assert.match(result.logs.join('\n'), /REVIEW_OUTPUT_SELF_CHECK_PASSED/u);

    fs.unlinkSync(outputPath);
    const stdinCommand = /^Required last step if ReviewOutputPath is not writable:.*repository root: (.+)$/mu.exec(prompt)?.[1];
    assert.ok(stdinCommand);
    const stdinArgs = splitCommandLine(stdinCommand).slice(2);
    assert.ok(stdinArgs.includes('--check-only'));
    assert.ok(stdinArgs.includes('--review-output-stdin'));
    const stdin = spawnSync(process.execPath, [require.resolve('../../../../../../src/cli/main'), ...stdinArgs], {
        cwd: repoRoot, input: JSON.stringify(report), encoding: 'utf8'
    });
    assert.ifError(stdin.error);
    assert.equal(stdin.status, 0, stdin.stderr);
    assert.match(stdin.stdout, /REVIEW_OUTPUT_SELF_CHECK_PASSED/u);
}

it('accepts a report authored solely from the prepared launch prompt template', async (t) => {
    await checkReportFromPreparedPrompt(t);
});

it('prepares a launch and accepts its report when a task criterion resembles a secret', async (t) => {
    await checkReportFromPreparedPrompt(t, 'Verify the example Authorization: Bearer test-fixture-value is handled.');
});

it('prints a self-check bound to a non-default review context path for both output modes', async (t) => {
    await checkReportFromPreparedPrompt(t, undefined, 'T-PROMPT-REPORT-code-custom-review-context.json');
});
