export const TASK_QUEUE_STATUS_MARKERS: Readonly<Record<string, string>> = Object.freeze({
    TODO: '🟦',
    IN_PROGRESS: '🟨',
    IN_REVIEW: '🟧',
    DONE: '🟩',
    BLOCKED: '🟥',
    SPLIT_REQUIRED: '🟫',
    DECOMPOSED: '🟪'
});

export function normalizeTaskQueueStatusCell(statusCell: string | null): string {
    return String(statusCell || '').trim().toUpperCase();
}

function isTaskQueueDraftStatusCell(statusCell: string | null): boolean {
    return /^(?:⬜️?\s*)?DRAFT$/u.test(normalizeTaskQueueStatusCell(statusCell));
}

export function readTaskQueueDraftStartRefusal(taskId: string, statusCell: string | null): string | null {
    return isTaskQueueDraftStatusCell(statusCell)
        ? `Task ${taskId} is a draft; the operator must change its status to TODO before it can start.`
        : null;
}

/** DRAFT cannot start, so it reads as an inactive row like TODO: a missing journal is expected. */
export const TASK_QUEUE_INACTIVE_STATUSES: ReadonlySet<string> = new Set(['TODO', 'DRAFT']);

/**
 * Status for queue inventory readers (cleanup, WIP preview, task-data erasure). Garda itself writes `⬜ DRAFT` rows for
 * out-of-scope follow-ups, so DRAFT is a known status here; anything else unknown stays null.
 */
export function readTaskQueueInventoryStatusToken(statusCell: string | null): string | null {
    return readTaskQueueStatusToken(statusCell) ?? (isTaskQueueDraftStatusCell(statusCell) ? 'DRAFT' : null);
}

export function readTaskQueueStatusToken(statusCell: string | null): string | null {
    const normalized = normalizeTaskQueueStatusCell(statusCell);
    for (const [status, marker] of Object.entries(TASK_QUEUE_STATUS_MARKERS)) {
        if (normalized === status || normalized === marker) {
            return status;
        }
        if (normalized.startsWith(marker)) {
            const withoutMarker = normalized.slice(marker.length).trim();
            if (withoutMarker === status) {
                return status;
            }
        }
    }
    return null;
}

export function formatCanonicalTaskQueueStatusCell(statusCell: string | null): string {
    const statusToken = readTaskQueueStatusToken(statusCell);
    if (!statusToken) {
        return String(statusCell || '').trim();
    }
    return `${TASK_QUEUE_STATUS_MARKERS[statusToken]} ${statusToken}`;
}

export function formatTaskQueueStatusCell(existingCell: string, nextStatus: string): string {
    const normalizedStatus = normalizeTaskQueueStatusCell(nextStatus);
    const leadingWhitespace = existingCell.match(/^\s*/)?.[0] ?? ' ';
    const trailingWhitespace = existingCell.match(/\s*$/)?.[0] ?? ' ';
    const formattedStatus = TASK_QUEUE_STATUS_MARKERS[normalizedStatus]
        ? `${TASK_QUEUE_STATUS_MARKERS[normalizedStatus]} ${normalizedStatus}`
        : normalizedStatus;
    return `${leadingWhitespace}${formattedStatus}${trailingWhitespace}`;
}
