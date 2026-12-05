import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sha256RedactedJsonPayload } from '../../../../src/core/redaction';
import { classifyReviewRemediationDelta } from '../../../../src/gates/review-remediation/review-remediation-delta';
import { createTempRepo } from '../../cli/commands/gate-test-helpers';
import { buildLeafTestDeltaClassification } from '../next-step/next-step-benchmark-remediation-fixture';

// T-487 D3: a test reverted to HEAD during remediation leaves the current preflight scope but stayed in the DELTA
// union, so the DELTA contract could never match the preflight scope (dead end). It now names the file and goes FULL.
test('a baseline file reverted out of the current scope makes the remediation FULL and names the file', () => {
    const repoRoot = createTempRepo();
    try {
        const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator/runtime/reviews');
        fs.mkdirSync(reviewsRoot, { recursive: true });
        const preflightPath = path.join(reviewsRoot, 'T-REVERT-preflight.json');
        fs.writeFileSync(preflightPath, '{}\n');
        const fixedTest = 'tests/fixed.test.ts', revertedTest = 'tests/reverted.test.ts';
        const kept = buildLeafTestDeltaClassification({ repoRoot, taskId: 'T-REVERT', reviewType: 'test', changedFile: fixedTest,
            preflightPath, preflightSha256: sha256RedactedJsonPayload({}), profilePolicySnapshot: {},
            unchangedScopeFiles: { [revertedTest]: 'it("task edit", () => {});\n' } });
        assert.equal(kept.full_review_required, false, kept.reason);

        // The agent reverts the second test to its HEAD content; the current preflight no longer lists it.
        fs.writeFileSync(path.join(repoRoot, revertedTest), 'it("head", () => {});\n');
        const delta = classifyReviewRemediationDelta({ repoRoot, taskId: 'T-REVERT', reviewType: 'test',
            baselineArtifactPath: kept.baseline.artifact_path, baselineArtifactSha256: kept.baseline.artifact_sha256,
            currentChangedFiles: [fixedTest] });
        assert.equal(delta.full_review_required, true);
        assert.ok(delta.full_review_reasons.includes(
            `left the task scope after the authenticated baseline (reverted to HEAD): ${revertedTest}`), delta.reason);
    } finally {
        fs.rmSync(repoRoot, { recursive: true, force: true });
    }
});
