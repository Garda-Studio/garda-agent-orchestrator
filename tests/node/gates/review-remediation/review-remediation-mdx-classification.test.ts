import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { sha256RedactedJsonPayload } from '../../../../src/core/redaction';
import { isSafeOrdinaryDocumentationPath } from '../../../../src/gates/preflight/classify-change-doc-safety';
import { classifyReviewRemediationDelta } from '../../../../src/gates/review-remediation/review-remediation-delta';
import { buildDefaultReviewRemediationModePolicy } from '../../../../src/policy/review-remediation-mode-policy';
import { createTempRepo } from '../../cli/commands/gate-test-helpers';
import { buildLeafTestDeltaClassification } from '../next-step/next-step-benchmark-remediation-fixture';
import { makeConfig } from '../preflight/classify-change-test-support';

test('a redacted value in a document keeps the document out of the review mode, even when the redacted line changes', () => {
    const repoRoot = createTempRepo();
    try {
        const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator/runtime/reviews');
        fs.mkdirSync(reviewsRoot, { recursive: true });
        const preflightPath = path.join(reviewsRoot, 'T-DOC-preflight.json');
        fs.writeFileSync(preflightPath, '{}\n');
        const isOrdinaryDocument = (file: string): boolean => isSafeOrdinaryDocumentationPath(file, makeConfig());
        const readme = 'store-frontend/README.md';
        const secretLine = 'Set API_TOKEN=abc123def456 before the first run.\n';
        const baseline = buildLeafTestDeltaClassification({ repoRoot, taskId: 'T-DOC', reviewType: 'code',
            changedFile: 'store-frontend/src/lib/api.ts', preflightPath, preflightSha256: sha256RedactedJsonPayload({}),
            profilePolicySnapshot: {}, unchangedScopeFiles: { [readme]: `# Store\n${secretLine}Usage notes.\n` } });
        assert.ok(isOrdinaryDocument(readme));
        const classify = () => classifyReviewRemediationDelta({ repoRoot, taskId: 'T-DOC', reviewType: 'code',
            baselineArtifactPath: baseline.baseline.artifact_path, baselineArtifactSha256: baseline.baseline.artifact_sha256,
            currentChangedFiles: ['store-frontend/src/lib/api.ts', readme], isOrdinaryDocument,
            modePolicy: buildDefaultReviewRemediationModePolicy() });

        // Field T-014-2-F1: the README held a redacted token line, so an ordinary wording edit counted as 'global'.
        fs.writeFileSync(path.join(repoRoot, readme), `# Store\n${secretLine}Usage notes, updated.\n`);
        const wording = classify();
        assert.deepEqual(wording.changed_files, ['store-frontend/src/lib/api.ts']);
        assert.ok(wording.unchanged_files.includes(readme));
        assert.equal(wording.category, 'production');
        assert.equal(wording.documents_only, false);
        assert.equal(wording.full_review_required, false, wording.reason);
        assert.equal(wording.mode_policy_assessment?.mode, 'DELTA');

        fs.writeFileSync(path.join(repoRoot, readme), '# Store\nSet API_TOKEN=zzz999yyy888 before the first run.\nUsage notes.\n');
        // 1.4.4: a document never makes a change global; a FULL reviewer would read the same redacted line.
        const secret = classify();
        assert.deepEqual(secret.changed_files, ['store-frontend/src/lib/api.ts']);
        assert.ok(secret.unchanged_files.includes(readme));
        assert.equal(secret.category, 'production');
        assert.equal(secret.full_review_required, false, secret.reason);
        assert.equal(secret.mode_policy_assessment?.mode, 'DELTA');
    } finally {
        fs.rmSync(repoRoot, { recursive: true, force: true });
    }
});

test('MDX pages remain in remediation scope while ordinary documentation stays out', () => {
    const repoRoot = createTempRepo();
    try {
        const reviewsRoot = path.join(repoRoot, 'garda-agent-orchestrator/runtime/reviews');
        fs.mkdirSync(reviewsRoot, { recursive: true });
        const preflightPath = path.join(reviewsRoot, 'T-MDX-preflight.json');
        fs.writeFileSync(preflightPath, '{}\n');
        const config = makeConfig({ ordinary_doc_paths: ['pages/**', 'components/**', 'docs/**', 'doc/**', 'documentation/**'] });
        const isOrdinaryDocument = (file: string): boolean => isSafeOrdinaryDocumentationPath(file, config);

        for (const [index, file] of ['pages/blog.mdx', 'components/Intro.mdx', 'pages/security.mdx',
            'src/docs/guide.mdx', 'docs/guide.mdx', 'doc/guide.mdx', 'documentation/guide.mdx'].entries()) {
            const taskId = `T-MDX-${index}`;
            const baseline = buildLeafTestDeltaClassification({ repoRoot, taskId, reviewType: 'code', changedFile: file,
                preflightPath, preflightSha256: sha256RedactedJsonPayload({}), profilePolicySnapshot: {} });
            const delta = classifyReviewRemediationDelta({ repoRoot, taskId, reviewType: 'code',
                baselineArtifactPath: baseline.baseline.artifact_path, baselineArtifactSha256: baseline.baseline.artifact_sha256,
                currentChangedFiles: [file], isOrdinaryDocument });
            const ordinaryDoc = file === 'docs/guide.mdx' || file === 'doc/guide.mdx' || file === 'documentation/guide.mdx';
            assert.equal(delta.documents_only, ordinaryDoc, file);
            assert.deepEqual(delta.changed_files, [file], file);
            if (ordinaryDoc) {
                assert.equal(delta.full_review_required, true, file);
                assert.equal(delta.file_deltas[0].reason, 'path is a document', file);
            } else {
                assert.equal(delta.file_deltas[0].category, 'global', file);
            }
        }

        const taskId = 'T-MDX-MIXED';
        const baseline = buildLeafTestDeltaClassification({ repoRoot, taskId, reviewType: 'code', changedFile: 'src/index.ts',
            preflightPath, preflightSha256: sha256RedactedJsonPayload({}), profilePolicySnapshot: {} });
        const delta = classifyReviewRemediationDelta({ repoRoot, taskId, reviewType: 'code',
            baselineArtifactPath: baseline.baseline.artifact_path, baselineArtifactSha256: baseline.baseline.artifact_sha256,
            currentChangedFiles: ['src/index.ts', 'pages/blog.mdx', 'docs/guide.mdx'], isOrdinaryDocument });
        assert.equal(delta.documents_only, false);
        assert.deepEqual(delta.changed_files, ['pages/blog.mdx', 'src/index.ts']);
        assert.equal(delta.scope.membership_unchanged, false);
        assert.equal(delta.full_review_required, true);

        for (const [file, contents] of [['docs/code.mdx', 'export const value = 1;\n'],
            ['docs/tool.md', '#!/usr/bin/env bash\n']]) {
            fs.mkdirSync(path.join(repoRoot, 'docs'), { recursive: true });
            fs.writeFileSync(path.join(repoRoot, file), contents);
            const executable = classifyReviewRemediationDelta({ repoRoot, taskId, reviewType: 'code',
                baselineArtifactPath: baseline.baseline.artifact_path, baselineArtifactSha256: baseline.baseline.artifact_sha256,
                currentChangedFiles: ['src/index.ts', file], isOrdinaryDocument });
            assert.equal(executable.documents_only, false);
            assert.ok(executable.changed_files.includes(file), file);
            assert.equal(executable.full_review_required, true, file);
        }
    } finally {
        fs.rmSync(repoRoot, { recursive: true, force: true });
    }
});
