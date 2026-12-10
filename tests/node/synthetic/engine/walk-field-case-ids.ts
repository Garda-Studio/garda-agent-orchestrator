import { T212_FIELD_CASE_IDS } from './walk-decomposition-field-scenarios';
import { F_TASK_LOW_FIELD_CASE_IDS } from './walk-recovery-coverage-scenarios';

/** Field cases for the defects of the 1.4.4 final review (case-r144-*, review-r144-freshness, fix144-review). */
export const R144_FIELD_CASE_IDS = ['field-r144-lane-enable-keeps-passed-reviews', 'field-r144-lane-disable-keeps-passed-reviews',
    'field-r144-lane-enable-with-criteria-change',
    'field-r144-protected-restart-keeps-criteria', 'field-r144-protected-restart-after-agent-supplement',
    'field-r144-protected-restart-operator-criteria-change', 'field-r144-protected-restart-confirms-agent-supplement',
    'field-r144-omitted-required-lane-refresh', 'field-r144-unavailable-required-lane', 'field-r144-disabled-required-lane-after-selection',
    'field-r144-red-changed-declared-fixture', 'field-r144-failed-task-local-compile-retry',
    'field-r144-criteria-change-double-context', 'field-r144-criteria-change-double-context-operator-intent',
    'field-r144-depth-change-double-context'] as const;

/**
 * Ready but not registered.
 * - Legacy prefix: such a history cannot reach review in 1.4.4 because task-test selection still requires a strict PASS history
 *   (T-469 item 3, moved to 2.0). Register these when T-469 lands; until then they would fail on that known defect.
 */
export const R144_KNOWN_GAP_IDS = ['field-r144-legacy-prefix-continue', 'field-r144-legacy-prefix-forged-launch'] as const;

export const R144_BACKFILL_FIELD_CASE_IDS = ['field-r144-renamed-parent-audit', 'field-r144-update-active-task',
    'field-r144-update-draft-status', 'field-r144-workflow-set-no-change',
    'field-r144-review-cycle-mark-blocked', 'field-r144-update-operator-closed-task',
    'field-r144-test-failure-stale', 'field-r144-test-failure-own', 'field-r144-test-failure-outside',
    'field-r144-test-failure-superset', 'field-r144-test-failure-flaky',
    'field-r144-test-failure-docs-only',
    'field-r144-update-legacy-built-in-profile'] as const;

/** Stable public selection: GARDA_SYNTHETIC_WALK_ONLY=field-cases. */
export const FIELD_CASE_IDS = ['field-misleading-in-scope-refusal',
    'field-onlinesample-passed-delta-after-test-repair', 'field-project-command-reselection', 'field-cmd-call-argv', 'field-onlinesample-op035-follow-up-attribution', 'field-onlinesample-t006-7-1-audit-only',
    'field-onlinesample-t022-1-closeout', 'field-onlinesample-op050-case-source',
    // OnlineSample T-030 (OP-066): a git mv rename source is committed with its audited destination.
    'field-onlinesample-t030-rename-commit',
    // ExampleApp T-030-F1: a transport-changed copy of a completed reviewer report records the authenticated bytes.
    'field-exampleapp-t030f1-output-restore',
    // ExampleApp T-016-F1: output written before a blocking launch recorded delegation start records on the first attempt.
    'field-exampleapp-t016f1-blocking-launch',
    // OnlineSample T-032: a test review leaving its selected cases UNRESOLVED is refused at record, not at the gate.
    'field-onlinesample-t032-unresolved-case',
    // OnlineSample T-032: an expected-red task at the clean baseline writes only the failing test first and records RED.
    'field-onlinesample-t032-expected-red-test-first', 'field-onlinesample-t032-expected-red-planned-scope',
    // OnlineSample T-033: a passing class-command run that did not bind a case must not hide that case's own GREEN.
    'field-onlinesample-t033-native-case-shadowing',
    // OnlineSample T-012-1: GREEN of a retained RED is offered as the RED's exact command with its selected cases.
    'field-onlinesample-t0121-exact-green-command',
    // OnlineSample T-012-1: TDD is RED, fix, GREEN of the same command. A scope extension with a second RED class and an
    // unrelated test baseline keeps restart-review-cycle working; a build failure is no RED and says how to run the tests.
    'field-onlinesample-t0121-scope-extension-baseline', 'field-onlinesample-t0121-build-failure-red',
    // Sample T-014-2-F1: each review is measured from its own last review, whichever review starts the restart.
    'field-onlinesample-t014-2-f1-failed-lane-delta', 'field-onlinesample-t014-2-f1-origin-periodic-full',
    // T-403: a stale failure whose cause is gone must route to the retry of the failed step (OP-056).
    'field-onlinesample-op056-config-drift-resolved', 'field-onlinesample-op056-retry-while-drifted-resolved',
    'field-onlinesample-op056-control-plane-retry-while-drifted-resolved',
    // T-437: next-step's own task-test selection must progress while the live quality baseline is older than shipped.
    'field-t437-stale-quality-baseline-selection',
    // T-437: an agent mistake in a closeout evidence step on the unchanged reviewed tree is corrected by rerunning that step.
    'field-t437-doc-impact-flag-mismatch', 'field-t437-unchanged-reclassification-keeps-reviews', ...R144_FIELD_CASE_IDS,
    // T-212: a decomposition decision is checked against the work, and an authenticated split gets its rows from Garda.
    ...T212_FIELD_CASE_IDS, ...R144_BACKFILL_FIELD_CASE_IDS,
    // OnlineSample T-014-2-F1: a follow-up task's LOW-only review passes and is linked in TASK.md; MEDIUM+LOW restarts.
    ...F_TASK_LOW_FIELD_CASE_IDS] as const;
