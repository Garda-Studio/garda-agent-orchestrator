import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { runHumanCommitCommand } from '../../../../src/cli/commands/gates';
import { buildTaskAuditSummary } from '../../../../src/gates/task-audit/task-audit-summary';
import { isLocalControlPlaneCommitPath } from '../../../../src/gates/task-audit/task-audit-summary-drift';
import { runGit } from '../../cli/commands/gate-test-helpers';
import type { WalkScenario } from './navigator-walk';

export const T030_RENAME_COMMIT_FIELD_CASE_ID = 'field-onlinesample-t030-rename-commit';

const TASK = 'T-WALK';
const SOURCE = 'src/legacy/format.ts';
const DESTINATION = 'src/status/format.ts';
const BODY = `export function formatStatus(value: string) {\n${Array.from({ length: 20 }, (_, index) => `    // step ${index}\n`).join('')}    return value;\n}\n`;

/** OnlineSample T-030 (OP-066): a `git mv` rename plus modification is audited, then committed by the native human-commit gate. */
export function renameCommitFieldScenario(): WalkScenario {
    let moved = false;
    return {
        id: T030_RENAME_COMMIT_FIELD_CASE_ID,
        disturbanceReason: 'OP-066: OnlineSample T-030 renamed files with git mv; human-commit rejected each rename source as unrelated staged scope.',
        edits: [{ path: 'src/app.ts', append: 'export const changed = true;\n' }, { path: 'tests/app.test.ts', append: '// covered\n' }],
        expectedModes: ['code:FULL', 'test:FULL'],
        expectedReviews: { code: 1, test: 1 },
        setup: root => {
            moved = false;
            fs.mkdirSync(path.join(root, path.dirname(SOURCE)), { recursive: true });
            fs.writeFileSync(path.join(root, SOURCE), BODY);
            runGit(root, ['add', '--', SOURCE]);
            runGit(root, ['commit', '-qm', 'Seed the file the task renames']);
        },
        act: async (root, gate) => {
            if (moved || !['implementation', 'materialize-planned-scope'].includes(String(gate))) return false;
            // The agent moves the file with Git, then edits it; the default implementation step applies the other edits.
            fs.mkdirSync(path.join(root, path.dirname(DESTINATION)), { recursive: true });
            runGit(root, ['mv', SOURCE, DESTINATION]);
            fs.writeFileSync(path.join(root, DESTINATION), `// moved status formatter\n${BODY}`);
            moved = true;
            return false;
        },
        inspectResult: async (root, result) => {
            assert.equal(result.outcome, 'done', result.detail);
            assert.ok(moved, 'The agent must actually rename the file with git mv');
            const accepted = buildTaskAuditSummary({ taskId: TASK, repoRoot: root });
            assert.equal(accepted.status, 'PASS', JSON.stringify(accepted.blockers));
            const files = accepted.final_closeout.implementation_summary.changed_files!.filter(file => !isLocalControlPlaneCommitPath(file));
            assert.ok(files.includes(DESTINATION) && !files.includes(SOURCE), JSON.stringify(files));
            const before = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();
            runGit(root, ['add', '--', ...files]);
            assert.equal(await runHumanCommitCommand(['--operator-confirmed', 'yes', '--operator-confirmed-at-utc', new Date().toISOString(),
                '--task-id', TASK, '-m', 'test: accept the renamed task'], { cwd: root }), 0);
            const head = runGit(root, ['rev-parse', 'HEAD']).stdout.trim();
            assert.equal(runGit(root, ['rev-parse', 'HEAD^']).stdout.trim(), before);
            assert.deepEqual(runGit(root, ['diff-tree', '--no-commit-id', '--no-renames', '-r', '--name-only', '-z', head])
                .stdout.split('\0').filter(Boolean).sort(), [...files, SOURCE].sort());
            assert.equal(runGit(root, ['show', `HEAD:${DESTINATION}`]).stdout, `// moved status formatter\n${BODY}`);
            assert.equal(runGit(root, ['diff', '--cached', '--name-only']).stdout.trim(), '');
            const postCommit = buildTaskAuditSummary({ taskId: TASK, repoRoot: root });
            assert.equal(postCommit.status, 'PASS', JSON.stringify(postCommit.blockers));
        }
    };
}
