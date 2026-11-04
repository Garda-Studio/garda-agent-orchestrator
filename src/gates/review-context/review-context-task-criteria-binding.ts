import * as path from 'node:path';
import { cloneFrozenJson } from '../../core/immutable-json';
import { createInvocationReadMemoKey, memoizeInvocationRead } from '../../core/invocation-read-observation';
import { TASK_QUEUE_FILENAME } from '../../core/orchestration-constants';
import { parseTaskMdTableRow } from '../../core/task-md-table';
import { stringSha256 } from '../../gate-runtime/hash';
import { readReviewTaskCard } from './review-context-task-card';
import { readReviewValidationBytes } from './review-validation-invocation';

/**
 * The task criteria a review was judged against: the task's own TASK.md row text (title and notes, every
 * row with the task id), the task intent the preflight was classified with, and the acceptance criteria of
 * the task card the row links. Status, owner, dates and other tasks' rows are workflow bookkeeping, not
 * criteria. Text keeps its case; only whitespace (line endings, runs, padding) and Unicode composition are
 * normalized, so a reworded, re-cased or moved criterion always changes the fingerprint.
 */
export interface TaskCriteriaBinding {
    schema: typeof TASK_CRITERIA_BINDING_SCHEMA;
    task_id: string;
    task_rows: Array<{ title: string; notes: string }>;
    task_intent: string;
    task_card_acceptance_criteria: string[];
    sha256: string;
}

export const TASK_CRITERIA_BINDING_SCHEMA = 'garda.task-criteria-binding.v1';

export function normalizeTaskCriteriaText(value: unknown): string {
    return String(value ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function digestTaskCriteria(binding: Omit<TaskCriteriaBinding, 'sha256'>): string {
    return stringSha256(JSON.stringify([
        binding.schema, binding.task_id, binding.task_rows.map((row) => [row.title, row.notes]),
        binding.task_intent, binding.task_card_acceptance_criteria
    ]))!;
}

/** The intent a preflight was classified with (`classify-change --task-intent`). */
export function resolvePreflightTaskIntent(preflight: Record<string, unknown> | null | undefined): string {
    const snapshot = isRecord(preflight?.effective_review_snapshot) ? preflight.effective_review_snapshot : null;
    const inputs = isRecord(snapshot?.inputs) ? snapshot.inputs : null;
    return normalizeTaskCriteriaText(inputs?.task_intent ?? preflight?.task_intent ?? preflight?.taskIntent ?? '');
}

function readTaskCriteriaRows(repoRoot: string, taskId: string): TaskCriteriaBinding['task_rows'] {
    let text: string;
    try {
        text = readReviewValidationBytes(path.join(repoRoot, TASK_QUEUE_FILENAME)).toString('utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
        throw error;
    }
    return text.split(/\r?\n/u)
        .map((line) => parseTaskMdTableRow(line))
        .filter((cells) => cells.length >= 9 && cells[0].trimmed === taskId)
        .map((cells) => ({ title: normalizeTaskCriteriaText(cells[4].trimmed), notes: normalizeTaskCriteriaText(cells[8].trimmed) }))
        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

interface TaskCriteriaSources { task_rows: TaskCriteriaBinding['task_rows']; task_card_acceptance_criteria: string[] }
const TASK_CRITERIA_SOURCES = createInvocationReadMemoKey<TaskCriteriaSources>('task-criteria-sources-v1');

/** TASK.md rows and linked-card acceptance criteria, read once per observed invocation. */
function readTaskCriteriaSources(repoRoot: string, taskId: string): TaskCriteriaSources {
    const sources = memoizeInvocationRead(TASK_CRITERIA_SOURCES, JSON.stringify([path.resolve(repoRoot), taskId]), () => cloneFrozenJson({
        task_rows: taskId ? readTaskCriteriaRows(repoRoot, taskId) : [],
        task_card_acceptance_criteria: (readReviewTaskCard(repoRoot, taskId || null)?.acceptance_criteria ?? []).map(normalizeTaskCriteriaText)
    })).value;
    return {
        task_rows: sources.task_rows.map((row) => ({ title: row.title, notes: row.notes })),
        task_card_acceptance_criteria: [...sources.task_card_acceptance_criteria]
    };
}

/** Reads the current task criteria. An ambiguous or unsafe task-card link throws, as the review-context reader does. */
export function computeTaskCriteriaBinding(options: {
    repoRoot: string;
    taskId: string;
    preflight: Record<string, unknown> | null | undefined;
}): TaskCriteriaBinding {
    const taskId = String(options.taskId || '').trim();
    const sources = readTaskCriteriaSources(options.repoRoot, taskId);
    const unsigned: Omit<TaskCriteriaBinding, 'sha256'> = {
        schema: TASK_CRITERIA_BINDING_SCHEMA,
        task_id: taskId,
        task_rows: sources.task_rows,
        task_intent: resolvePreflightTaskIntent(options.preflight),
        task_card_acceptance_criteria: sources.task_card_acceptance_criteria
    };
    return { ...unsigned, sha256: digestTaskCriteria(unsigned) };
}

/** A recorded binding whose digest matches its own fields, or null for a missing or altered one. */
export function readTaskCriteriaBinding(value: unknown): TaskCriteriaBinding | null {
    if (!isRecord(value) || value.schema !== TASK_CRITERIA_BINDING_SCHEMA || typeof value.task_id !== 'string'
        || typeof value.task_intent !== 'string' || !Array.isArray(value.task_rows)
        || !Array.isArray(value.task_card_acceptance_criteria) || typeof value.sha256 !== 'string') return null;
    const rows = value.task_rows.map((row) => isRecord(row) && typeof row.title === 'string' && typeof row.notes === 'string'
        ? { title: row.title, notes: row.notes } : null);
    const acceptance = value.task_card_acceptance_criteria;
    if (rows.some((row) => !row) || acceptance.some((entry) => typeof entry !== 'string')) return null;
    const unsigned: Omit<TaskCriteriaBinding, 'sha256'> = {
        schema: TASK_CRITERIA_BINDING_SCHEMA, task_id: value.task_id, task_intent: value.task_intent,
        task_rows: rows as TaskCriteriaBinding['task_rows'], task_card_acceptance_criteria: acceptance as string[]
    };
    return digestTaskCriteria(unsigned) === value.sha256.toLowerCase() ? { ...unsigned, sha256: value.sha256.toLowerCase() } : null;
}

/**
 * The one notion of "task criteria changed" (operator rule: every review repeats in FULL). Fails closed: a
 * missing, unreadable or altered binding on either side counts as a change.
 */
export function hasTaskCriteriaChanged(recorded: unknown, current: unknown): boolean {
    const before = readTaskCriteriaBinding(recorded);
    const after = readTaskCriteriaBinding(current);
    return !before || !after || before.task_id !== after.task_id || before.sha256 !== after.sha256;
}

/** Contexts written since task-card criteria joined the review context must carry the criteria binding. */
export function reviewContextRequiresTaskCriteriaBinding(reviewContext: Record<string, unknown>): boolean {
    return reviewContext.task_criteria_binding !== undefined
        || (isRecord(reviewContext.task_criteria) && 'task_card' in reviewContext.task_criteria);
}

export function getReviewContextTaskCriteriaViolation(options: {
    reviewContext: Record<string, unknown>;
    repoRoot: string;
    taskId: string;
    preflight: Record<string, unknown> | null | undefined;
}): string | null {
    if (!reviewContextRequiresTaskCriteriaBinding(options.reviewContext)) return null;
    let current: TaskCriteriaBinding;
    try {
        current = computeTaskCriteriaBinding(options);
    } catch (error) {
        return `Task criteria for '${options.taskId}' cannot be read: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (!hasTaskCriteriaChanged(options.reviewContext.task_criteria_binding, current)) return null;
    return `Task criteria changed since this review context was built (the task's TASK.md row, task intent or ` +
        `linked task-card acceptance criteria): recorded task_criteria_binding.sha256=` +
        `${readTaskCriteriaBinding(options.reviewContext.task_criteria_binding)?.sha256 || 'missing or invalid'}; ` +
        `current=${current.sha256}. Every review repeats in FULL against the current criteria.`;
}
