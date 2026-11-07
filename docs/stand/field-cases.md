# Adding a field regression

Every defect found outside the stand gets a permanent `field-…` scenario, even when an existing synthetic family appears similar. Keep its source task/incident ID and the distinguishing conditions in the scenario description.

1. Add its ordinary project inputs under `tests/fixtures/stacks/` or derive a fixture in `engine/walk-field-cases.ts`. Preserve the real project shape, command argv, previous selection and failure conditions. Fake only the toolchain; execute the real navigator and public native commands.
2. Add the ID to `FIELD_CASE_IDS`, `FIELD_CASE_SCENARIOS` and the `field-cases` check in `stand-properties.json` for both full and sweep. Add a property/check mapping for any new error class. Meta-tests must reject an omitted scenario; never declare a product dead end as an expected handoff.
3. Supply an independent `inspectResult` assertion for the defect, required routes, DONE and exact review counts/modes. Observe offered commands with `inspectNavigation` before the synthetic agent chooses or substitutes anything. Test meaningful negative controls: removing a target, changing argv or suppressing the offered recovery must fail.
4. Produce gate evidence through native commands. For migration, build an immutable older revision with the existing dependencies and run its actual commands in the disposable project. Preserve old timeline/artifact bytes; do not manufacture old receipts, rewrite FAILED to PASS or backdate events.
5. Run the field family with `GARDA_SYNTHETIC_WALK_ONLY` set to its comma-separated IDs, `GARDA_SYNTHETIC_WALK_LEVEL=full`, seed `1785881697`, provider `Codex`, and `GARDA_SYNTHETIC_WALK_JOBS=3`. Keep the native report and scenario ID when a product defect remains. Fix product code in its owning worktree.
6. Record deliberate expectation-source changes through `stand.cjs baseline --kind expectations --candidate current` with a concrete written reason. Review counts/modes and all old work budgets remain binding. Do not calibrate away a field failure.

The initial cases are OnlineSample T-006-6 (old project-command selection and unattributed broad FAILED, external Spring parent, unrelated JaCoCo excludes, two tests in modules a/b, narrowing with `-pl a,b -Dtest=A,B`, grouped follow-up, DONE), the misleading in-scope refusal, the missing own-test reselection offer for a project-command selection, and `.cmd` CALL argv distortion. The Windows case checks argv observed by the child process; execution on a different OS does not certify Windows shell behavior.

Synthetic runners do not certify Maven, Java, shell behavior on another OS or a real agent's choices. External acceptance uses manually authorized three-OS CI, T-406/T-408 and real projects.
