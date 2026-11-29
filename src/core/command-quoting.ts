export function quoteCommandValue(value: string): string {
    const text = String(value);
    if (/["$`]/.test(text)) {
        if (process.platform === 'win32') {
            return `'${text.replace(/'/g, "''")}'`;
        }
        return `'${text.replace(/'/g, "'\\''")}'`;
    }
    return `"${text.replace(/\\/g, '\\\\')}"`;
}

/**
 * The reviewer's read-only self-check, bound to the review context its launch used. The launch handoff and the
 * correction handoff both build it here, so a context at a non-default path is always the one checked.
 */
export function buildReviewerSelfCheckCommand(cliPrefix: string, taskId: string, reviewType: string, reviewContextPath: string | null): string {
    const quote = (value: string) => quoteCommandValue(value.replace(/\\/g, '/'));
    return `${cliPrefix} gate record-review-result --check-only --task-id ${quote(taskId)} --review-type ${quote(reviewType)}`
        + (reviewContextPath ? ` --review-context-path ${quote(reviewContextPath)}` : '');
}
