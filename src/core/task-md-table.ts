import { formatCanonicalTaskQueueStatusCell } from './task-queue/task-queue-status';

export interface TaskMdTableCell {
    raw: string;
    trimmed: string;
    start: number;
    end: number;
}

const ACTIVE_QUEUE_HEADING = '## Active Queue';
const LOWER_HUMAN_SUMMARY_HEADINGS = new Set([
    '## User Summary (RU)',
    '## Блок очереди'
]);
const ACTIVE_QUEUE_HEADER = ['ID', 'Status', 'Priority', 'Area', 'Title', 'Owner', 'Updated', 'Profile', 'Notes'] as const;
const CANONICAL_ACTIVE_QUEUE_COLUMN_COUNT = 9;
const MIN_SEPARATOR_WIDTH = 3;

export interface CanonicalActiveTaskQueueRow {
    lineIndex: number;
    rawLine: string;
    cells: TaskMdTableCell[];
    taskId: string;
    status: string;
    priority: string;
    area: string;
    title: string;
    owner: string;
    updated: string;
    profile: string;
    notes: string;
}

export interface CanonicalActiveTaskQueueDiagnostic {
    kind: 'malformed_row' | 'duplicate_id' | 'second_table';
    lineIndex: number;
    taskId: string | null;
    message: string;
}

export interface CanonicalActiveTaskQueueParseResult {
    found: boolean;
    rows: CanonicalActiveTaskQueueRow[];
    unavailableReason: string | null;
    /** Rows that could not be read and duplicate IDs; authoritative consumers must refuse to act on them. */
    diagnostics?: CanonicalActiveTaskQueueDiagnostic[];
}

function isEscapedPipe(row: string, index: number): boolean {
    let backslashCount = 0;
    for (let cursor = index - 1; cursor >= 0 && row[cursor] === '\\'; cursor -= 1) {
        backslashCount += 1;
    }
    return backslashCount % 2 === 1;
}

export function parseTaskMdTableRow(row: string): TaskMdTableCell[] {
    const delimiterIndexes: number[] = [];

    for (let index = 0; index < row.length; index += 1) {
        if (row[index] === '|' && !isEscapedPipe(row, index)) {
            delimiterIndexes.push(index);
        }
    }

    if (delimiterIndexes.length < 2) {
        return [];
    }

    const cells: TaskMdTableCell[] = [];
    for (let index = 0; index < delimiterIndexes.length - 1; index += 1) {
        const start = delimiterIndexes[index] + 1;
        const end = delimiterIndexes[index + 1];
        const raw = row.slice(start, end);
        cells.push({
            raw,
            trimmed: raw.trim(),
            start,
            end
        });
    }

    const lastDelimiter = delimiterIndexes[delimiterIndexes.length - 1];
    // Whitespace after the closing pipe (editor or copy-paste artifact) is not an extra cell.
    if (lastDelimiter < row.length - 1 && row.slice(lastDelimiter + 1).trim() !== '') {
        const start = lastDelimiter + 1;
        const raw = row.slice(start);
        cells.push({
            raw,
            trimmed: raw.trim(),
            start,
            end: row.length
        });
    }

    return cells;
}

export function replaceTaskMdTableCell(row: string, cellIndex: number, nextCellRaw: string): string | null {
    const cells = parseTaskMdTableRow(row);
    if (cellIndex < 0 || cellIndex >= cells.length) {
        return null;
    }

    const targetCell = cells[cellIndex];
    return row.slice(0, targetCell.start) + nextCellRaw + row.slice(targetCell.end);
}

function findActiveQueueTableIndexes(lines: readonly string[]): {
    headerIndex: number;
    separatorIndex: number;
    rowsStartIndex: number;
    rowsEndIndex: number;
} | null {
    const activeQueueIndex = lines.findIndex((line) => line.trim() === ACTIVE_QUEUE_HEADING);
    if (activeQueueIndex < 0) {
        return null;
    }

    let headerIndex = -1;
    for (let index = activeQueueIndex + 1; index < lines.length; index += 1) {
        if (lines[index].trim().startsWith('|')) {
            headerIndex = index;
            break;
        }
        if (lines[index].trim().startsWith('## ')) {
            return null;
        }
    }
    if (headerIndex < 0 || headerIndex + 1 >= lines.length) {
        return null;
    }

    const separatorIndex = headerIndex + 1;
    if (!lines[separatorIndex].trim().startsWith('|')) {
        return null;
    }

    const rowsStartIndex = separatorIndex + 1;
    let rowsEndIndex = rowsStartIndex;
    while (rowsEndIndex < lines.length && lines[rowsEndIndex].trim().startsWith('|')) {
        rowsEndIndex += 1;
    }

    return { headerIndex, separatorIndex, rowsStartIndex, rowsEndIndex };
}

function isSeparatorCell(value: string): boolean {
    return /^:?-{3,}:?$/.test(value.trim());
}

function cellsMatchCanonicalActiveQueueHeader(cells: readonly TaskMdTableCell[]): boolean {
    return cells.length === CANONICAL_ACTIVE_QUEUE_COLUMN_COUNT
        && cells.every((cell, index) => {
            if (index === 5) {
                return cell.trimmed === 'Owner' || cell.trimmed === 'Assignee';
            }
            return cell.trimmed === ACTIVE_QUEUE_HEADER[index];
        });
}

function cellsMatchCanonicalSeparator(cells: readonly TaskMdTableCell[]): boolean {
    return cells.length === CANONICAL_ACTIVE_QUEUE_COLUMN_COUNT
        && cells.every((cell) => isSeparatorCell(cell.trimmed));
}

function isLowerHumanSummaryHeading(line: string): boolean {
    return LOWER_HUMAN_SUMMARY_HEADINGS.has(line.trim());
}

export function findFirstCanonicalQueueTableIndexes(lines: readonly string[]): {
    headerIndex: number;
    separatorIndex: number;
    rowsStartIndex: number;
    rowsEndIndex: number;
} | null {
    for (let headerIndex = 0; headerIndex < lines.length - 1; headerIndex += 1) {
        if (isLowerHumanSummaryHeading(lines[headerIndex])) {
            return null;
        }
        const headerCells = parseTaskMdTableRow(lines[headerIndex]);
        if (!cellsMatchCanonicalActiveQueueHeader(headerCells)) {
            continue;
        }
        const separatorIndex = headerIndex + 1;
        const separatorCells = parseTaskMdTableRow(lines[separatorIndex]);
        if (!cellsMatchCanonicalSeparator(separatorCells)) {
            continue;
        }
        const rowsStartIndex = separatorIndex + 1;
        let rowsEndIndex = rowsStartIndex;
        while (rowsEndIndex < lines.length && lines[rowsEndIndex].trim().startsWith('|')) {
            rowsEndIndex += 1;
        }
        return { headerIndex, separatorIndex, rowsStartIndex, rowsEndIndex };
    }
    return null;
}

/** Index of a table line after the first Active Queue table but before the next section heading, or -1. */
function findSecondActiveQueueTableLine(lines: readonly string[], rowsEndIndex: number): number {
    for (let index = rowsEndIndex; index < lines.length; index += 1) {
        const line = lines[index].trim();
        if (/^#{1,2}\s/u.test(line)) return -1;
        if (line.startsWith('|')) return index;
    }
    return -1;
}

export function parseCanonicalActiveTaskQueue(content: string): CanonicalActiveTaskQueueParseResult {
    const lines = content.split(/\r?\n/);
    const activeQueueRange = findActiveQueueTableIndexes(lines);
    const range = activeQueueRange || findFirstCanonicalQueueTableIndexes(lines);
    if (!range) {
        return {
            found: false,
            rows: [],
            unavailableReason: 'Canonical ## Active Queue section not found.'
        };
    }

    const headerCells = parseTaskMdTableRow(lines[range.headerIndex]);
    const separatorCells = parseTaskMdTableRow(lines[range.separatorIndex]);
    if (!cellsMatchCanonicalActiveQueueHeader(headerCells) || !cellsMatchCanonicalSeparator(separatorCells)) {
        return {
            found: false,
            rows: [],
            unavailableReason: 'Canonical Active Queue 9-column table header not found.'
        };
    }

    const rows: CanonicalActiveTaskQueueRow[] = [];
    const diagnostics: CanonicalActiveTaskQueueDiagnostic[] = [];
    const seenIds = new Map<string, number>();
    for (let index = range.rowsStartIndex; index < range.rowsEndIndex; index += 1) {
        const rawLine = lines[index];
        const cells = parseTaskMdTableRow(rawLine);
        if (cells.length !== CANONICAL_ACTIVE_QUEUE_COLUMN_COUNT) {
            diagnostics.push({
                kind: 'malformed_row', lineIndex: index, taskId: cells[0]?.trimmed || null,
                message: `TASK.md line ${index + 1} has ${cells.length} cells instead of ${CANONICAL_ACTIVE_QUEUE_COLUMN_COUNT}.`
            });
            continue;
        }
        if (cells[0].trimmed.toLowerCase() === 'id' || cellsMatchCanonicalSeparator(cells)) {
            continue;
        }
        const idKey = cells[0].trimmed.toLowerCase();
        const firstLine = seenIds.get(idKey);
        if (firstLine !== undefined) {
            diagnostics.push({
                kind: 'duplicate_id', lineIndex: index, taskId: cells[0].trimmed,
                message: `TASK.md line ${index + 1} repeats task ID ${cells[0].trimmed} from line ${firstLine + 1}.`
            });
        } else {
            seenIds.set(idKey, index);
        }
        rows.push({
            lineIndex: index,
            rawLine,
            cells,
            taskId: cells[0].trimmed,
            status: cells[1].trimmed,
            priority: cells[2].trimmed,
            area: cells[3].trimmed,
            title: cells[4].trimmed,
            owner: cells[5].trimmed,
            updated: cells[6].trimmed,
            profile: cells[7].trimmed,
            notes: cells[8].trimmed
        });
    }

    // Only the first table is the queue: rows of a second table (an IN_PROGRESS task, too) would be invisible.
    const secondTableLine = activeQueueRange ? findSecondActiveQueueTableLine(lines, range.rowsEndIndex) : -1;
    if (secondTableLine >= 0) {
        diagnostics.push({
            kind: 'second_table', lineIndex: secondTableLine, taskId: null,
            message: `TASK.md line ${secondTableLine + 1} starts a second table under ## Active Queue; only the first table is read, `
                + 'so its rows are invisible to Garda. Move them into the first Active Queue table.'
        });
    }

    return {
        found: true,
        rows,
        unavailableReason: null,
        diagnostics
    };
}

/** Throws with every line-numbered diagnostic so destructive or authoritative consumers never guess. */
export function assertCanonicalActiveTaskQueueIntegrity(queue: CanonicalActiveTaskQueueParseResult): void {
    if (queue.diagnostics && queue.diagnostics.length > 0) {
        throw new Error(`TASK.md queue is ambiguous: ${queue.diagnostics.map(item => item.message).join(' ')} `
            + 'Fix or remove these rows, then retry.');
    }
}

function formatTaskMdTableRowValues(values: readonly string[]): string {
    return `| ${values.join(' | ')} |`;
}

function formatTaskMdTableSeparator(widths: readonly number[]): string {
    return `|${widths
        .map((width) => '-'.repeat(Math.max(MIN_SEPARATOR_WIDTH, width + 2)))
        .join('|')}|`;
}

export function formatActiveTaskQueueTable(content: string): string {
    const newline = content.includes('\r\n') ? '\r\n' : '\n';
    const hasTrailingNewline = content.endsWith('\n');
    const lines = content.split(/\r?\n/);
    if (hasTrailingNewline && lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
    }

    const range = findActiveQueueTableIndexes(lines) || findFirstCanonicalQueueTableIndexes(lines);
    if (!range) {
        return content;
    }

    const headerCells = parseTaskMdTableRow(lines[range.headerIndex]);
    const separatorCells = parseTaskMdTableRow(lines[range.separatorIndex]);
    if (
        !cellsMatchCanonicalActiveQueueHeader(headerCells)
        || !cellsMatchCanonicalSeparator(separatorCells)
    ) {
        return content;
    }

    const parsedRows: string[][] = [];
    for (let index = range.rowsStartIndex; index < range.rowsEndIndex; index += 1) {
        const cells = parseTaskMdTableRow(lines[index]);
        if (cells.length !== CANONICAL_ACTIVE_QUEUE_COLUMN_COUNT) {
            return content;
        }
        const row = cells.map((cell) => cell.trimmed);
        row[1] = formatCanonicalTaskQueueStatusCell(row[1]);
        parsedRows.push(row);
    }

    const headerValues = headerCells.map((cell) => cell.trimmed);
    const widths = headerValues.map(header => header.length);

    const formattedLines = [
        formatTaskMdTableRowValues(headerValues),
        formatTaskMdTableSeparator(widths),
        ...parsedRows.map((row) => formatTaskMdTableRowValues(row))
    ];

    const nextLines = [
        ...lines.slice(0, range.headerIndex),
        ...formattedLines,
        ...lines.slice(range.rowsEndIndex)
    ];
    const nextContent = nextLines.join(newline);
    return hasTrailingNewline ? `${nextContent}${newline}` : nextContent;
}

/**
 * Garda-owned TASK.md section that links the low findings a review follow-up (F) task left open.
 * The findings stay in the review findings-disposition artifact; TASK.md holds one link per task and review type.
 */
export const OPEN_LOW_REVIEW_FINDINGS_HEADING = '## Open LOW review findings';
const MANAGED_END_MARKER = '<!-- garda-agent-orchestrator:managed-end -->';

export function openLowReviewFindingsEntryPrefix(taskId: string, reviewType?: string): string {
    return reviewType ? `- ${taskId} (${reviewType} review):` : `- ${taskId} (`;
}

export function formatOpenLowReviewFindingsEntry(
    taskId: string,
    reviewType: string,
    lowCount: number,
    artifactPath: string
): string {
    return `${openLowReviewFindingsEntryPrefix(taskId, reviewType)} ${lowCount} LOW → ${artifactPath.replace(/\\/gu, '/')}`;
}

function isSectionEnd(line: string): boolean {
    const trimmed = line.trim();
    return /^#{1,2}\s/u.test(trimmed) || trimmed === MANAGED_END_MARKER;
}

/** Entry lines of the section, in file order; an absent section has none. */
export function readOpenLowReviewFindingsEntries(content: string): string[] {
    const lines = String(content || '').split(/\r?\n/u);
    const headingIndex = lines.findIndex((line) => line.trim() === OPEN_LOW_REVIEW_FINDINGS_HEADING);
    if (headingIndex < 0) return [];
    const entries: string[] = [];
    for (let index = headingIndex + 1; index < lines.length && !isSectionEnd(lines[index]); index += 1) {
        if (lines[index].trim().startsWith('- ')) entries.push(lines[index].trim());
    }
    return entries;
}

/**
 * Replaces the section entries. The section sits at the end of the managed block (after the queue table) or,
 * without a managed block, at the end of the file. An empty entry list removes the section.
 */
export function rewriteOpenLowReviewFindings(content: string, update: (entries: string[]) => string[]): string {
    const source = String(content || '');
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    const current = readOpenLowReviewFindingsEntries(source);
    const next = update([...current]);
    if (next.length === current.length && next.every((entry, index) => entry === current[index])) return source;

    const lines = source.split(/\r?\n/u);
    const headingIndex = lines.findIndex((line) => line.trim() === OPEN_LOW_REVIEW_FINDINGS_HEADING);
    if (headingIndex >= 0) {
        let end = headingIndex + 1;
        while (end < lines.length && !isSectionEnd(lines[end])) end += 1;
        let start = headingIndex;
        while (start > 0 && lines[start - 1].trim() === '') start -= 1;
        lines.splice(start, end - start);
    }
    if (next.length > 0) {
        const markerIndex = lines.findIndex((line) => line.trim() === MANAGED_END_MARKER);
        let insertAt = markerIndex >= 0 ? markerIndex : lines.length;
        if (markerIndex < 0) {
            while (insertAt > 0 && lines[insertAt - 1].trim() === '') insertAt -= 1;
        }
        const section = ['', OPEN_LOW_REVIEW_FINDINGS_HEADING, '', ...next];
        lines.splice(insertAt, 0, ...section);
    } else if (headingIndex >= 0) {
        const markerIndex = lines.findIndex((line) => line.trim() === MANAGED_END_MARKER);
        if (markerIndex < 0 && source.endsWith('\n') && lines[lines.length - 1] !== '') lines.push('');
    }
    return lines.join(newline);
}

/** Keeps the section of an existing managed block when update regenerates the block from the template. */
export function carryOpenLowReviewFindingsSection(existingBlock: string, nextBlock: string): string {
    const entries = readOpenLowReviewFindingsEntries(existingBlock);
    return entries.length > 0 ? rewriteOpenLowReviewFindings(nextBlock, () => entries) : nextBlock;
}
