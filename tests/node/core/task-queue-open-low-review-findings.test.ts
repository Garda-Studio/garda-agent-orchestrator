import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
    recordOpenLowReviewFindings,
    removeOpenLowReviewFindingsForTask
} from '../../../src/core/task-queue/task-queue-repository';
import {
    OPEN_LOW_REVIEW_FINDINGS_HEADING,
    parseCanonicalActiveTaskQueue,
    readOpenLowReviewFindingsEntries
} from '../../../src/core/task-md-table';
import { buildTaskContentWithExistingQueue } from '../../../src/materialization/content-builders/content-builders-task-queue';

const MANAGED_START = '<!-- garda-agent-orchestrator:managed-start -->';
const MANAGED_END = '<!-- garda-agent-orchestrator:managed-end -->';

function taskMd(extraRows: string[] = []): string {
    return [
        '# Operator plan',
        '',
        MANAGED_START,
        '# TASK.md',
        '',
        '## Active Queue',
        '| ID | Status | Priority | Area | Title | Owner | Updated | Profile | Notes |',
        '|---|---|---|---|---|---|---|---|---|',
        '| T-1 | 🟩 DONE | P1 | core | Parent | unassigned | 2026-12-01 | balanced | Parent notes. |',
        '| T-1-F1 | 🟨 IN_PROGRESS | P2 | core | Follow-up | unassigned | 2026-12-01 | fast | Child of `T-1`. |',
        ...extraRows,
        MANAGED_END,
        '',
        '## Task Candidates',
        ''
    ].join('\n');
}

function withRepo(content: string, run: (repoRoot: string, taskPath: string) => void): void {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-open-low-'));
    const taskPath = path.join(repoRoot, 'TASK.md');
    fs.writeFileSync(taskPath, content, 'utf8');
    try {
        run(repoRoot, taskPath);
    } finally {
        fs.rmSync(repoRoot, { recursive: true, force: true });
    }
}

const ARTIFACT = 'garda-agent-orchestrator/runtime/reviews/T-1-F1-code-findings-disposition-' + 'a'.repeat(64) + '.json';

test('open LOW review findings get one line per task and review type inside the managed block', () => {
    withRepo(taskMd(), (repoRoot, taskPath) => {
        recordOpenLowReviewFindings(repoRoot, {
            taskId: 'T-1-F1', reviewType: 'code', lowCount: 3, dispositionArtifactPath: path.join(repoRoot, ARTIFACT)
        });
        recordOpenLowReviewFindings(repoRoot, {
            taskId: 'T-1-F1', reviewType: 'test', lowCount: 1, dispositionArtifactPath: ARTIFACT.replace('-code-', '-test-')
        });
        let content = fs.readFileSync(taskPath, 'utf8');
        assert.deepEqual(readOpenLowReviewFindingsEntries(content), [
            `- T-1-F1 (code review): 3 LOW → ${ARTIFACT}`,
            `- T-1-F1 (test review): 1 LOW → ${ARTIFACT.replace('-code-', '-test-')}`
        ]);
        const headingIndex = content.indexOf(OPEN_LOW_REVIEW_FINDINGS_HEADING);
        assert.ok(headingIndex > content.indexOf('| T-1-F1 |') && headingIndex < content.indexOf(MANAGED_END));
        const queue = parseCanonicalActiveTaskQueue(content);
        assert.equal(queue.found, true);
        assert.deepEqual(queue.rows.map((row) => row.taskId), ['T-1', 'T-1-F1']);
        assert.deepEqual(queue.diagnostics, []);

        // A later result of the same review type replaces or clears its line.
        recordOpenLowReviewFindings(repoRoot, {
            taskId: 'T-1-F1', reviewType: 'code', lowCount: 2, dispositionArtifactPath: ARTIFACT
        });
        recordOpenLowReviewFindings(repoRoot, {
            taskId: 'T-1-F1', reviewType: 'test', lowCount: 0, dispositionArtifactPath: ARTIFACT
        });
        content = fs.readFileSync(taskPath, 'utf8');
        assert.deepEqual(readOpenLowReviewFindingsEntries(content), [`- T-1-F1 (code review): 2 LOW → ${ARTIFACT}`]);
    });
});

test('task-reset cleanup removes only the reset task lines and drops an empty section', () => {
    withRepo(taskMd(), (repoRoot, taskPath) => {
        const original = fs.readFileSync(taskPath, 'utf8');
        recordOpenLowReviewFindings(repoRoot, {
            taskId: 'T-1-F1', reviewType: 'code', lowCount: 1, dispositionArtifactPath: ARTIFACT
        });
        recordOpenLowReviewFindings(repoRoot, {
            taskId: 'T-2-F1', reviewType: 'code', lowCount: 1, dispositionArtifactPath: ARTIFACT
        });
        removeOpenLowReviewFindingsForTask(repoRoot, 'T-1-F1');
        assert.deepEqual(readOpenLowReviewFindingsEntries(fs.readFileSync(taskPath, 'utf8')),
            [`- T-2-F1 (code review): 1 LOW → ${ARTIFACT}`]);
        removeOpenLowReviewFindingsForTask(repoRoot, 'T-2-F1');
        assert.equal(fs.readFileSync(taskPath, 'utf8'), original);
    });
});

test('update keeps the open LOW review findings section when it regenerates the managed block', () => {
    withRepo(taskMd(), (repoRoot, taskPath) => {
        recordOpenLowReviewFindings(repoRoot, {
            taskId: 'T-1-F1', reviewType: 'code', lowCount: 1, dispositionArtifactPath: ARTIFACT
        });
        const existing = fs.readFileSync(taskPath, 'utf8');
        const template = [
            MANAGED_START,
            '# TASK.md',
            '',
            'New template preamble.',
            '',
            '## Active Queue',
            '| ID | Status | Priority | Area | Title | Owner | Updated | Profile | Notes |',
            '|---|---|---|---|---|---|---|---|---|',
            '| T-001 | 🟩 DONE | P1 | process | Template row | unassigned | 2026-01-01 | default | Template. |',
            MANAGED_END,
            ''
        ].join('\n');
        const updated = buildTaskContentWithExistingQueue(template, existing) || '';
        assert.match(updated, /New template preamble\./u);
        assert.deepEqual(readOpenLowReviewFindingsEntries(updated), [`- T-1-F1 (code review): 1 LOW → ${ARTIFACT}`]);
        assert.deepEqual(parseCanonicalActiveTaskQueue(updated).rows.map((row) => row.taskId), ['T-1', 'T-1-F1']);
        assert.equal(buildTaskContentWithExistingQueue(template, updated), updated);
    });
});
