import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readJsonFile as readCanonical } from '../../../../src/cli/commands/gate-review-handlers/launch/review-artifact-path-support';
import { readJsonFile as readLaunch } from '../../../../src/cli/commands/gate-review-handlers/launch/review-launch-artifact-fields';
import { resolveReviewerHandoffArtifactBinding, resolveReviewerPromptArtifactBinding } from '../../../../src/gates/review/review-prompt-artifact';

for (const [readerName, read] of [['canonical', readCanonical], ['launch', readLaunch]] as const) {
    for (const label of ['Reviewer launch artifact', 'Reviewer launch input artifact', 'Reviewer launch lane reservation']) {
        test(`${readerName}: missing, corrupt and non-object ${label} refuse with an operator recovery`, () => {
            const root = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-lost-launch-'));
            const file = path.join(root, 'evidence.json');
            try {
                for (const content of [null, '{', '[]']) {
                    if (content !== null) fs.writeFileSync(file, content);
                    assert.throws(() => read(file, label), error => {
                        assert.ok(error instanceof Error);
                        assert.match(error.message, /evidence\.json/u);
                        assert.match(error.message, /Ask the operator to reset this task with task-reset and enter it again/u);
                        assert.doesNotMatch(error.message, /ENOENT:|^SyntaxError:/u);
                        return true;
                    });
                    assert.equal(fs.existsSync(file), content !== null);
                    if (content !== null) assert.equal(fs.readFileSync(file, 'utf8'), content);
                }
            } finally { fs.rmSync(root, { recursive: true, force: true }); }
        });
    }
}

for (const [gateName, recovery] of [
    ['prepare-reviewer-launch', /Run build-review-context/u],
    ['record-reviewer-delegation-started', /Run build-review-context/u],
    ['complete-reviewer-launch', /Run record-reviewer-launch-failed/u],
    ['record-review-result', /Run restart-coherent-cycle/u]
] as const) {
    test(`${gateName}: lost prompt and handoff artifacts retain refusal and name the applicable recovery`, () => {
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-lost-prompt-'));
        try {
            const input = { repoRoot, contextPath: path.join(repoRoot, 'context.json'), gateName,
                reviewContext: {
                    rule_context: { artifact_path: 'prompt.md', artifact_sha256: 'a'.repeat(64) },
                    reviewer_handoff: { manifest: { artifact_path: 'manifest.json', artifact_sha256: 'b'.repeat(64) } }
                } };
            assert.throws(() => resolveReviewerPromptArtifactBinding(input), recovery);
            assert.throws(() => resolveReviewerHandoffArtifactBinding({ ...input, handoffKey: 'manifest', artifactLabel: 'reviewer evidence manifest' }), recovery);
            assert.deepEqual(fs.readdirSync(repoRoot), [], 'refusal must not reconstruct any evidence');
        } finally { fs.rmSync(repoRoot, { recursive: true, force: true }); }
    });
}
