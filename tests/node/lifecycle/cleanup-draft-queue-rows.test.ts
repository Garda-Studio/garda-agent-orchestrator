import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { inspectDisposableAuthority } from '../../../src/lifecycle/cleanup/owned-disposable-artifact-inventory';
import { readErasureQueue, resolveErasureSelection, TaskErasureReadSnapshot } from '../../../src/lifecycle/cleanup/task-erasure-selection';
import { createWip, makeWipRepo, preview, writeQueue } from './cleanup-wip-fixtures';

// T-485: Garda writes `⬜ DRAFT` rows for out-of-scope follow-ups. Queue inventory readers treat them as inactive rows
// (like TODO without a journal) instead of refusing the whole queue with "unknown status".
describe('DRAFT queue rows in cleanup readers', () => {
    let root: string;
    beforeEach(() => { root = makeWipRepo(); });
    afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

    const draftQueue = (status = '⬜ DRAFT') => writeQueue(root, [{ taskId: 'T-CLEAN-1', status: 'DONE' },
        { taskId: 'T-CLEAN-2', status, notes: 'Out-of-scope follow-up' }]);

    it('task-data erasure reads a DRAFT row as a known inactive row', () => {
        draftQueue();
        const rows = readErasureQueue(new TaskErasureReadSnapshot(root));
        assert.deepEqual(rows.map(row => row.taskId), ['T-CLEAN-1', 'T-CLEAN-2']);
        const blockers: Parameters<typeof resolveErasureSelection>[3] = [];
        const { statuses } = resolveErasureSelection(root, ['T-CLEAN-2'], rows, blockers);
        assert.deepEqual(statuses, [{ task_id: 'T-CLEAN-2', status: 'DRAFT' }]);
        assert.equal(blockers.some(blocker => blocker.code === 'ACTIVE_TASK'), false);
        draftQueue('🟦 MAYBE');
        assert.throws(() => readErasureQueue(new TaskErasureReadSnapshot(root)), /unknown status: T-CLEAN-2/u);
    });

    it('disposable artifact authority accepts a DRAFT row without a journal', () => {
        draftQueue();
        const bundle = path.join(root, 'garda-agent-orchestrator');
        const snapshot = inspectDisposableAuthority(root, bundle, 'T-CLEAN-1', []);
        assert.deepEqual(snapshot.blockers, []);
        draftQueue('🟦 MAYBE');
        assert.throws(() => inspectDisposableAuthority(root, bundle, 'T-CLEAN-1', []), /unknown status/u);
    });

    it('WIP cleanup preview stays READY beside a DRAFT row', () => {
        createWip(root);
        draftQueue();
        const result = preview({ targetRoot: root, taskIds: ['T-CLEAN-1'] });
        assert.equal(result.status, 'READY', result.blockers.join('\n'));
        draftQueue('🟦 MAYBE');
        const unknown = preview({ targetRoot: root, taskIds: ['T-CLEAN-1'] });
        assert.equal(unknown.status, 'BLOCKED');
        assert.ok(unknown.blockers.some(blocker => /unknown status: T-CLEAN-2/u.test(blocker)), unknown.blockers.join('\n'));
    });
});
