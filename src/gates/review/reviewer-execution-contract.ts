export {
    REVIEWER_FOCUSED_SELF_VALIDATION_TOPIC, REVIEWER_MISSING_FOCUSED_VALIDATION_MARKER,
    REVIEWER_MISSING_FOCUSED_TEST_ACTION, REVIEWER_MISSING_FOCUSED_VALIDATION_ACTION,
    REVIEWER_MISSING_FOCUSED_TEST_MARKER_TEMPLATE, REVIEWER_MISSING_FOCUSED_VALIDATION_MARKER_TEMPLATE,
    buildReviewerFocusedSelfValidationContractLines
} from '../../core/templates';

/**
 * For the launching agent: a reviewer without write access returns its review JSON instead of writing ReviewOutputPath,
 * so a missing output file is not a failed review.
 */
export const REVIEWER_RETURNED_OUTPUT_SAVE_NOTE = 'The reviewer needs no write access: if it returned its review JSON '
    + 'without writing ReviewOutputPath, save that exact JSON to ReviewOutputPath yourself, or pipe it to the printed '
    + 'record command when no ReviewOutputPath is given, then record it; '
    + 'do not relaunch the reviewer for a missing output file.';

/**
 * For the launching agent: some reviewers cannot run the read-only self-check, so the caller runs it on the returned
 * draft before completing the launch and sends the diagnostics back to the same reviewer.
 */
export const REVIEWER_CALLER_OUTPUT_CHECK_NOTE = 'Before complete-reviewer-launch, check the returned draft yourself: '
    + 'save the reviewer\'s JSON unchanged to ReviewOutputPath (never edit it), then run the read-only '
    + '`record-review-result --check-only ... --review-output-path` command from the launch prompt\'s "Required last step". '
    + 'If it prints diagnostics, send them verbatim to the same reviewer conversation (for example SendMessage, '
    + '`agy -r <conversation_id> -p`, `codex exec resume <thread_id>`, `claude -p --resume <session_id>`, '
    + 'or the provider\'s resume option) and ask for one corrected JSON object that fixes only those diagnostics and keeps its findings. '
    + 'If the provider cannot continue a conversation, send one new message to the same provider and reviewer role '
    + 'with the original launch prompt, the reviewer\'s previous JSON and the diagnostics, asking only for the corrected JSON. '
    + 'Save and check each answer the same way. After at most 2 correction rounds, run complete-reviewer-launch '
    + 'even if the check still fails.';

/** For the reviewer: how to answer the check diagnostics the launching agent sends back. */
export const REVIEWER_CALLER_CHECK_CORRECTION_LINE = 'If you cannot run commands or write files, return the JSON as your reply; '
    + 'the launching agent runs this check. If you receive its diagnostics, fix only those, keep your findings, '
    + 'do not redo the review, and return one corrected JSON object.';

export function buildReviewerTerminalContractLines(): string[] {
    return [
        '- This reviewer-only handoff is not task implementation under repository AGENTS/start-task rules: do not open TASK.md or `.agents/workflows/start-task.md`, do not enter task mode, and do not act as the orchestrator.',
        '- Reviewer terminal contract: inspect only the authenticated scope and write exactly one review JSON object to ReviewOutputPath when writable. Run the read-only record-review-result --check-only command in the launch handoff, piping the complete JSON to its stdin when ReviewOutputPath is not writable. Fix every diagnostic and repeat until it passes, then return that same object and stop.',
        '- Never invoke Garda navigation, launch, invocation, result recording, receipt, TASK.md, or project-memory commands; record-review-result --check-only is the required read-only exception.',
        '- Never launch a reviewer, subagent, or descendant agent, and never mutate source files, task state, reviewer control evidence, receipts, or other handoff artifacts.',
        '- The launcher/main agent exclusively owns delegation telemetry, result recording, downstream routing, completion, and cleanup after you return your single output.'
    ];
}
