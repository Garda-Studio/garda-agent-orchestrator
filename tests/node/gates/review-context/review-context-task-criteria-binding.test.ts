import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
    computeTaskCriteriaBinding,
    getReviewContextTaskCriteriaViolation,
    hasTaskCriteriaChanged,
    readTaskCriteriaBinding
} from '../../../../src/gates/review-context/review-context-task-criteria-binding';

const HEADER = ['| ID | Status | Priority | Area | Title | Owner | Updated | Profile | Notes |', '|---|---|---|---|---|---|---|---|---|'];
const CARD_LINK = '[T-1](docs/cards.md#t-1)';

function row(cells: { id?: string; status?: string; title?: string; owner?: string; updated?: string; notes?: string }): string {
    return `| ${cells.id ?? 'T-1'} | ${cells.status ?? 'TODO'} | P1 | app | ${cells.title ?? 'Change the status renderer'} | `
        + `${cells.owner ?? 'me'} | ${cells.updated ?? '2026-11-01'} | balanced | ${cells.notes ?? 'Keep the API.'} |`;
}

function withRepo(run: (repoRoot: string, write: (rows: string[], card?: string[]) => void) => void): void {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-criteria-binding-'));
    try {
        run(repoRoot, (rows, card) => {
            fs.writeFileSync(path.join(repoRoot, 'TASK.md'), [...HEADER, ...rows, ''].join('\n'));
            if (card) {
                fs.mkdirSync(path.join(repoRoot, 'docs'), { recursive: true });
                fs.writeFileSync(path.join(repoRoot, 'docs', 'cards.md'), ['# Cards', '', '## T-1', '', ...card, ''].join('\n'));
            }
        });
    } finally {
        fs.rmSync(repoRoot, { recursive: true, force: true });
    }
}

const preflight = (intent: string) => ({ task_id: 'T-1', effective_review_snapshot: { inputs: { task_intent: intent } } });

function binding(repoRoot: string, intent = 'Change the status renderer') {
    return computeTaskCriteriaBinding({ repoRoot, taskId: 'T-1', preflight: preflight(intent) });
}

test('task criteria: row bookkeeping, other rows and whitespace do not change the criteria', () => withRepo((repoRoot, write) => {
    write([row({})]);
    const before = binding(repoRoot);
    write([row({ status: 'IN_PROGRESS', owner: 'someone', updated: '2026-11-04' }), row({ id: 'T-2', title: 'Other task' })]);
    assert.equal(hasTaskCriteriaChanged(before, binding(repoRoot)), false);
    fs.writeFileSync(path.join(repoRoot, 'TASK.md'), [...HEADER, row({ title: '  Change   the\tstatus renderer ' }), ''].join('\r\n'));
    assert.equal(hasTaskCriteriaChanged(before, binding(repoRoot, ' Change the  status renderer\r\n')), false);
}));

test('task criteria: title, notes, case and the task intent are criteria', () => withRepo((repoRoot, write) => {
    write([row({})]);
    const before = binding(repoRoot);
    write([row({ title: 'Change the status renderer and reject empty status' })]);
    assert.equal(hasTaskCriteriaChanged(before, binding(repoRoot)), true);
    write([row({ notes: 'Keep the api.' })]);
    assert.equal(hasTaskCriteriaChanged(before, binding(repoRoot)), true);
    write([row({})]);
    assert.equal(hasTaskCriteriaChanged(before, binding(repoRoot, 'Change the status renderer and reject empty status')), true);
    write([row({}), row({ title: 'A conflicting duplicate row' })]);
    assert.equal(hasTaskCriteriaChanged(before, binding(repoRoot)), true);
}));

test('task criteria: linked task-card acceptance criteria count, and moving text into the card is a change', () => withRepo((repoRoot, write) => {
    write([row({ notes: `${CARD_LINK} Reject empty status.` })], ['### Acceptance criteria', '', '- Renders the status.']);
    const before = binding(repoRoot);
    assert.deepEqual(before.task_card_acceptance_criteria, ['Renders the status.']);
    write([row({ notes: `${CARD_LINK} Reject empty status.` })], ['### Acceptance criteria', '', '- Renders the status.', '- Rejects an empty status.']);
    assert.equal(hasTaskCriteriaChanged(before, binding(repoRoot)), true);
    write([row({ notes: CARD_LINK })], ['### Acceptance criteria', '', '- Renders the status.', '- Reject empty status.']);
    assert.equal(hasTaskCriteriaChanged(before, binding(repoRoot)), true);
    write([row({ notes: `${CARD_LINK} Reject empty status.` })], ['### Acceptance criteria', '', '-   Renders the status.  ']);
    assert.equal(hasTaskCriteriaChanged(before, binding(repoRoot)), false);
}));

test('task criteria: a missing or altered recorded binding counts as a change', () => withRepo((repoRoot, write) => {
    write([row({})]);
    const current = binding(repoRoot);
    assert.equal(hasTaskCriteriaChanged(undefined, current), true);
    assert.equal(hasTaskCriteriaChanged({ ...current, task_intent: 'Something else' }, current), true);
    assert.equal(readTaskCriteriaBinding({ ...current, task_rows: [] }), null);
    assert.equal(hasTaskCriteriaChanged(current, JSON.parse(JSON.stringify(current))), false);
}));

test('task criteria: review contexts are checked, legacy contexts without task-card criteria are not', () => withRepo((repoRoot, write) => {
    write([row({})]);
    const reviewed = binding(repoRoot);
    const options = { repoRoot, taskId: 'T-1', preflight: preflight('Change the status renderer') };
    assert.equal(getReviewContextTaskCriteriaViolation({ ...options, reviewContext: { task_criteria_binding: reviewed } }), null);
    assert.equal(getReviewContextTaskCriteriaViolation({ ...options, reviewContext: { task_criteria: { task_intent: {} } } }), null);
    assert.match(String(getReviewContextTaskCriteriaViolation({ ...options, reviewContext: { task_criteria: { task_card: null } } })),
        /missing or invalid/u);
    write([row({ title: 'Change the status renderer and reject empty status' })]);
    assert.match(String(getReviewContextTaskCriteriaViolation({ ...options, reviewContext: { task_criteria_binding: reviewed } })),
        /Every review repeats in FULL/u);
    fs.appendFileSync(path.join(repoRoot, 'TASK.md'), '[T-1](docs/a.md#t-1) [T-1](docs/b.md#t-1)\n');
    assert.match(String(getReviewContextTaskCriteriaViolation({ ...options, reviewContext: { task_criteria_binding: reviewed } })),
        /cannot be read: Ambiguous linked task card/u);
}));
