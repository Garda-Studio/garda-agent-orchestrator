/** Field cases for the defects of the 1.4.4 final review (case-r144-*, review-r144-freshness, fix144-review). */
export const R144_FIELD_CASE_IDS = ['field-r144-lane-enable-keeps-passed-reviews', 'field-r144-lane-disable-keeps-passed-reviews',
    'field-r144-lane-enable-with-criteria-change',
    'field-r144-omitted-required-lane-refresh', 'field-r144-unavailable-required-lane', 'field-r144-disabled-required-lane-after-selection',
    'field-r144-red-changed-declared-fixture', 'field-r144-failed-task-local-compile-retry'] as const;

/**
 * Ready but not registered: a legacy-prefix history cannot reach review in 1.4.4 because task-test selection still requires a strict PASS
 * history (T-469 item 3, moved to 2.0). Register these when T-469 lands; until then they would fail on that known defect.
 */
export const R144_KNOWN_GAP_IDS = ['field-r144-legacy-prefix-continue', 'field-r144-legacy-prefix-forged-launch'] as const;

/** Stable public selection: GARDA_SYNTHETIC_WALK_ONLY=field-cases. */
export const FIELD_CASE_IDS = ['field-misleading-in-scope-refusal',
    'field-onlinesample-passed-delta-after-test-repair', 'field-project-command-reselection', 'field-cmd-call-argv', 'field-onlinesample-op035-follow-up-attribution', 'field-onlinesample-t006-7-1-audit-only',
    'field-onlinesample-t022-1-closeout', ...R144_FIELD_CASE_IDS] as const;
