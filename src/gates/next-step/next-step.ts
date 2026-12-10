import { resolveGroupedFollowUpAuditBlockedRoute, resolveTerminalGroupedFollowUpRoute } from './next-step-closeout-routing';
import { clearWorkspacePlannedFiles, observeWorkspacePlannedFiles, workspacePlannedFilesDigest } from '../../core/workspace-planned-files';
import { getTaskModeEvidence } from '../task-mode/task-mode-evidence';
import { readGroupedCompletionMarker } from '../review/review-follow-up-lineage';
import { readInvocationTextFile } from '../../core/invocation-file-observation';
import { readPreflightRecordedFailureRecheck } from '../full-suite/recorded-out-of-scope-follow-ups';
import { resolvePendingCoherentScopeRoute } from './next-step-pending-coherent-scope';
import { fullSuiteFailureExecuted, readRecordedOutOfScopeFailures, recordedOutOfScopeNotice } from '../full-suite/recorded-out-of-scope-failures';
import { recordedOutOfScopeFollowUpViolations } from '../full-suite/recorded-out-of-scope-follow-ups';
import { resolveBaselineCheckRoute } from './next-step-baseline-check-route';
import { getChangedTestPaths, getExcludedTestPaths, formatFullSuiteTestSelectionViolations } from '../full-suite/full-suite-test-selection';
import { loadTaskFullSuiteConfig, MISSING_TASK_TEST_SELECTION, STALE_TASK_TEST_SELECTION } from '../full-suite/task-full-suite-config';
import { taskTestProcessEvidenceViolations } from '../full-suite/task-test-execution-proof';
import { navigationQueryForEvents, navigationLatestEvent } from '../../gate-runtime/timeline/task-navigation-query';
import { readInvocationVerifiedEventIndex } from '../../gate-runtime/timeline/task-events-integrity';
import { isTaskHistoryLedgerVerifiedPass } from '../../gate-runtime/timeline/task-history-ledger';
import { selectVerifiedEvents, verifiedEventPosition } from '../../gate-runtime/timeline/task-verified-event-index';
import { buildInterruptedRunRecoveryRoute, buildTaskTestSelectionCommand, buildTaskTestSelectionPrefill, resolveTestSelectionRoute, resolveOutOfScopeFullSuiteRoute, resolveTaskTestFailureRoute } from './next-step-full-suite-routing';
import { GitCommandError } from '../../core/git-helpers';
import { InvocationGitObservationError, withInvocationGitReadObservation } from '../../core/invocation-git-observation';
import { withInvocationReadObservation } from '../../core/invocation-read-observation';
import { RetryableInvocationError } from '../../core/retryable-invocation-error';
import { countNextStepWork, countNextStepArrayCopy, measureNextStepPhase, withNextStepMeasurement } from '../../core/next-step-measurement';
import { formatInstalledBundleMaintenanceGuidance } from '../protected-control-plane/installed-bundle-guard';
import { ExpectedRedEvidenceError, taskRequiresExpectedRed } from '../test-first/expected-red-evidence';
import { readLostPreflightSnapshot } from '../preflight/preflight-restoration';
import { findLatestTimelineEvent } from './next-step-timeline-readers';
import { resolveAuthoritativeReviewValidationObligations } from '../review-context/review-context-coverage';
import { resolveValidationSemanticReviewLanes } from '../../policy/effective-review-snapshot';
import * as fs from 'node:fs';
import { resolveReviewReuseClassificationConfig } from '../review-reuse/review-reuse';
import { createTaskTestScopeMatcher, normalizeFileRoleBindings } from '../../core/file-role-bindings';
import { taskValidationRequiresSemanticReview, type TaskValidationDeclaration } from '../../core/task-validation-plan';
import { hasReviewerOutputCopy } from '../review/review-output-copy';
import { readCloseoutLinkageRecovery } from '../completion/completion-linkage-recovery';
import { isValidatedCompletionFinalizationFailure } from '../completion/completion-finalization-retry';
import { findUnapprovedActiveImplementationOwners } from '../workspace/active-implementation-ownership';
import { assertWorkflowTransactionReadable } from '../../core/workflow-transaction-state';
import * as path from 'node:path';
import { types } from 'node:util';

import {
    LEGACY_REVIEW_EXECUTION_POLICY_MODE,
    resolveEffectiveReviewExecutionPolicyConfigFromWorkflowConfig,
    resolveReviewExecutionPolicyModeFromPreflight,
    type EffectiveReviewExecutionPolicyMode,
    type ResolvedReviewExecutionPolicyConfig
} from '../../core/review-execution-policy';
import {
    bindFullSuiteValidationBarrier,
    resolveCompiledReviewDependencyGraphFromPreflight
} from '../../core/review-dependency-graph';
import {
    assertEffectiveReviewSnapshotExecutionPolicyBinding,
    getEffectiveReviewSnapshotViolations,
    hasCurrentReviewDependencyGraphContract,
    type EffectiveReviewSnapshot,
    type FrozenReviewExecutionPolicyBinding
} from '../../policy/effective-review-snapshot';
import { isPlainRecord } from '../../core/records';
import { resolveNextStepRequiredReviewTypes } from './next-step-required-review-lanes';
import {
    readTaskQueueEntries,
    withTaskQueueReadSnapshot,
    type TaskQueueEntry
} from '../../core/task-queue-read';
import {
    resolveTaskResetAvailability
} from '../../core/task-reset-availability';
import {
    resolveReviewerResultRecoveryIdentity
} from '../review/security/reviewer-result-recovery-identity';
import {
    REVIEW_CONTEXT_OPAQUE_HANDOFF_INSTRUCTION,
    REVIEWER_CLEANUP_AFTER_RECEIPT_INSTRUCTION,
    REVIEWER_FRESH_CONTEXT_LAUNCH_INSTRUCTION,
    REVIEWER_REAL_SUBAGENT_OR_STOP_INSTRUCTION,
    REVIEWER_SESSION_REUSE_BOUNDARY_INSTRUCTION
} from '../../gate-runtime/reviewer-session-contract';
import {
    buildReviewVerdictTokenSet,
    formatAcceptedReviewVerdictTokens
} from '../../gate-runtime/review-context';
import {
    readReviewArtifactFileSha256,
    readReviewArtifactJsonFile,
    withReviewArtifactReadBarrier
} from '../../gate-runtime/review-artifacts';
import { withTaskIndexReadSnapshot } from '../../gate-runtime/reviews-index';
import { assertValidTaskId, inspectTaskEventFile, readTaskTimelineJsonlEntries, withTaskTimelineReadSnapshot } from '../../gate-runtime/task-events';
import {
    buildNavigationTaskAuditSummary,
    type TaskAuditSummaryResult
} from '../task-audit/task-audit-summary';
import {
    resolveEventsRoot,
    resolveReviewsRoot,
    type GateOutcome
} from '../task-audit/task-audit-summary-collectors';
import {
    readImmutableOrderedTaskEvents,
    type TaskAuditEvent
} from '../task-audit/task-audit-summary-lifecycle';
import {
    buildFullSuiteTimeoutForecast,
    formatFullSuitePerformanceGuidance,
    formatFullSuiteTimeoutForecast,
    isFullSuiteNotRequiredForDocsOnlyScope,
    isFullSuiteNotRequiredForZeroDiffNoReviewableScope,
    loadFullSuiteValidationConfig,
    resolveWorkflowConfigPath
} from '../full-suite/full-suite-validation';
import {
    isRestoredFullSuiteRepairParent,
    readFullSuiteRepairTaskMaterializationEvidence
} from '../full-suite/full-suite-repair-task';
import {
    findFullSuiteRepairChildHandoffState,
    isBlockingOutOfScopeFullSuiteFailure,
    resolveFullSuiteRepairDecompositionState
} from '../full-suite/full-suite-repair-decomposition';
import {
    sameRepairChildScopes,
    validateRepairChildChangedFiles
} from '../full-suite/full-suite-repair-child-scope';
import { buildDeclaredReviewCoverageContract } from '../review-context/review-context-coverage';
import { resolveRestartTaskIntent } from '../review-context/review-context-task-criteria-binding';
import {
    readRecoverableFullSuiteValidationRunMarker,
    resolveFullSuiteValidationRunMarkerPath
} from '../full-suite/full-suite-validation-run-marker';
import type {
    ReviewTrustSummary
} from '../review/review-trust-summary';
import {
    fileSha256,
    joinOrchestratorPath,
    normalizePath,
    resolvePathInsideRepo
} from '../shared/helpers';
import {
    normalizeWorkspaceRelativePath,
    normalizeWorkspaceRelativePaths
} from '../workspace/dirty-worktree-protection';
import {
    taskMetadataAllowsWorkflowConfigWork
} from '../workflow-config/workflow-config-work-paths';
import { getWorkflowConfigPreTaskBaselineState } from '../workflow-config/workflow-config-work-baseline';
import {
    collectKnownNonBlockingSignals,
    type KnownNonBlockingSignal
} from '../shared/known-nonblocking-signals';
import {
    isSourceCheckoutGeneratedRuntimeArtifactPath
} from '../shared/generated-runtime-artifacts';
import {
    resolveBundleRootForTarget,
    resolveBundleNameForTarget,
    UNCONFIGURED_COMPILE_GATE_COMMAND
} from '../../core/constants';
import {
    buildDefaultWorkflowConfig,
    isGardaSelfGuardDenyAgentEntryForBundle,
    type FullSuiteValidationPlacement
} from '../../core/workflow-config';
import {
    isOrchestratorSourceCheckout
} from '../protected-control-plane/protected-control-plane';
import {
    createProjectMemoryImpactLifecycleReader,
    type ProjectMemoryImpactLifecycleEvidence
} from '../project-memory-impact/project-memory-impact';
import { getCurrentNoOpEventSha256, getNoOpEvidence } from '../task-mode/no-op';
import {
    readOptionalMarkdownWorkingPlan,
    type TaskModeMarkdownWorkingPlanMetadata
} from '../task-mode/task-mode';
import {
    buildCurrentCycleOptionalSkillActivationIndex,
    buildCurrentCycleOptionalSkillDeclineIndex,
    buildMandatoryCurrentCycleOptionalSkillActivationIndex,
    computeOptionalSkillTaskTextSha256,
    getOptionalSkillSelectionArtifactViolations,
    getOptionalSkillSelectionConfigPath,
    isMandatoryOptionalSkillSelectionPolicyMode,
    isOptionalSkillSelectionPolicyConfigured,
    normalizeOptionalSkillPathEvidenceSource,
    normalizeOptionalSkillSelectionPolicyMode,
    normalizeOptionalSkillSelectionPhase,
    readOptionalSkillSelectionArtifact,
    readOptionalSkillSelectionPolicyConfig,
    readOptionalSkillSelectionTimelineEvidence
} from '../../runtime/optional-skill-selection';
import {
    readInstalledSkillPacks,
    suggestSkills
} from '../../runtime/skills';
import {
    getActiveTaskLifecycleGateIds,
    resolveFirstActiveTaskLifecycleGate
} from '../../runtime/task-lifecycle-phase-runtime';
import {
    readAttachedTaskPlanIntegrityFailure,
    readStartupCycleReadiness
} from './next-step-startup-readiness';
import {
    readStartupEvidenceRecovery,
    startupEvidenceFileMayBeLost
} from '../diagnostics/startup-evidence-recovery';
import {
    buildNextStepTaskStartGuidance,
    type NextStepTaskStartGuidanceSummary
} from './next-step-task-start-guidance';
import {
    selectTaskEntryRulePackFileNames
} from '../rule-pack/rule-pack-selection';
import { readFailedTaskModePublicationRecoveryRoute, readLostTaskModePolicyRecoveryRoute, readTaskModeProtectedManifestRecoveryRoute, readTaskTimelineIntegrityRoute, type NextStepStartupRouteOptions } from './next-step-startup-routing';
import { readReviewPolicyAdoption } from '../required-reviews/required-reviews-check-contracts';
import { createPreflightWorkspaceReadinessReader, hasAuthenticatedZeroDiffAuditScope } from './next-step-preflight-workspace-readiness';
import { readCompileReadiness } from './next-step-compile-full-suite-readiness';
import {
    getReviewCapabilities
} from '../preflight/classify-change-config';
import { isSafeOrdinaryDocumentationPath } from '../preflight/classify-change-doc-safety';
import { isConfirmedReviewFollowUpTaskSnapshot } from '../../core/review-follow-up-task-closure-policy';
import {
    resolveTaskRequiredReviewDeclaration,
    TaskRequiredReviewUnavailableError,
    TaskRequiredReviewSelectionError,
    assertTaskRequiredReviewSelection
} from '../preflight/classify-change-task-required-reviews';
import {
    assessReviewRemediationScopeBoundary,
    getTaskManualValidationBoundaryFiles
} from '../review-remediation/review-remediation-scope-boundary';
import {
    resolveIgnoredRemediationCommandChangedFiles
} from '../review-remediation/ignored-remediation-targets';
import {
    detectProviderFromEnvironment,
    type ProviderEnvironmentDetectionResult
} from '../../core/provider-registry';
import {
    evaluateScopeBudgetGuard,
    normalizeScopeBudgetGuardConfig,
    readScopeBudgetChangedFilesCount,
    readScopeBudgetChangedLinesTotal,
    type ScopeBudgetGuardEvaluation
} from '../../core/scope-budget-guard';
import {
    assessReviewCycleContinuationEvidence
} from '../review-cycle/review-cycle-continuation';
import { resolveTaskProfileSelection } from '../../policy/task-profile-selection';
import {
    resolveTaskProfileTaskDecompositionPolicy,
    type TaskProfilePolicySnapshot
} from '../../policy/task-profile-policy-snapshot';
import { validateWorkflowConfig } from '../../schemas/config-artifacts';
import {
    buildForcedSourceCheckoutRuntimeBuildCommand,
    detectSourceCheckoutRuntimeStaleness,
    type SourceCheckoutRuntimeStalenessResult
} from '../../validators/workspace-layout';
import {
    buildDefaultReviewScratchCommandPath
} from '../review/review-scratch-paths';
import {
    buildTaskQueueStatusContract,
    type TaskQueueStatusContract
} from '../../core/task-queue-status-contract';
import { readTaskQueueDraftStartRefusal } from '../../core/task-queue/task-queue-status';
import {
    isTaskQueueActiveStatus,
    isTaskQueueDoneStatus,
    isTaskQueueSplitRequiredStatus
} from '../../core/active-task-state';
import { isDecomposedParentTask } from './next-step-task-queue';
import {
    buildNextStepCoreArtifactSpecs,
    fullSuiteArtifactMatchesCurrentCycle,
    hasAcceptedDocsOnlyFullSuiteSkipArtifact
} from './next-step-readiness-readers';
import {
    buildTaskQueueFollowUpFingerprintIndex,
    getScopedDiffMetadataReadiness,
    readReviewArtifactState,
    readReviewTrust,
    scopedDiffExpectedForReview,
    type ReviewArtifactState
} from './next-step-review-artifact-readers';
import {
    resolveLockedReviewFindingPolicyFromPreflight
} from '../review/review-finding-disposition';
import {
    applyFullSuiteReadinessToReviewLaunchPlan,
    buildNextStepReviewLaunchPlan,
    describeBlockedReviewDependencies,
    getDownstreamReviewTypesFor,
    toNextStepBlockedReviewLanes
} from './next-step-review-launch-planner';
import {
    resolveReviewLaunchableLanePreparationRoute
} from './next-step-review-cycle-routing';
import {
    buildProviderNativeReviewerLaunchTargetSummary,
    buildReviewerReadinessChainSummary,
    getCurrentReviewerLaunchArtifactEvidenceForInvocation,
    timelineHasDelegatedReviewInvocationForCurrentContext,
    timelineHasDelegatedReviewRoutingAfterCompile
} from './next-step-reviewer-launch-evidence';
import {
    isFullSuiteSatisfiedBySemanticCycleResume,
    isReviewSatisfiedBySemanticCycleResume,
    buildFailedReviewImplementationRoute,
    resolveFailedReviewRemediationRoute,
    resolveStrictSequentialUpstreamReuseRoute,
    type ReviewReuseCandidateHint
} from './next-step-review-reuse-routing';
import {
    describeOrdinaryRestartFallback,
    finalizeReviewEvidenceOnlyRestartRoute
} from './next-step-review-evidence-only-restart';
import {
    readSemanticCycleResumeRoutingState
} from '../semantic-cycle-resume/semantic-cycle-routing';
import {
    isPassedIntermediateCommandEvent,
    readFocusedTestRequiredByReview,
    readPostReviewFocusedIntermediateEvidence
} from './next-step-focused-intermediate-evidence';
import {
    buildReviewGateChainStatusSummary,
    findStrictSequentialUpstreamNeedingCurrentCycleReuse,
    getHiddenReviewTimingTrustRemediation,
    reviewStateHasCurrentRecordedEvidence,
    reviewStateHasSatisfiedEvidence,
    timelineHasReviewContextPreparedAfterCompile,
    timelineHasReviewReuseRecordedAfterCompile
} from './next-step-review-evidence';
import {
    resolveDownstreamDependencyRebindDecisionRoute,
    resolveGroupedFollowUpMaterializationRoute,
    resolvePostReviewLifecycleDecisionRouteFromState
} from './next-step-post-review-routes';
import {
    resolveNextStepCompileGateRoute,
    resolveNextStepQualityChecklistRoute
} from './next-step-pre-review-routing';
import {
    buildBaselineOnlyPreImplementationRoute,
    buildExpectedRedTestFirstCommand,
    EXPECTED_RED_TEST_FIRST_TITLE,
    expectedRedTestFirstGuidance,
    readFreshEntryFollowUpScopeProtection
} from './next-step-pre-implementation-routing';
import {
    buildRetainedRedGreenCommands, buildStaleRedCommands,
    buildTestFirstExpectedFailureRoute,
    readRecordedCaseInvocation,
    readTestFirstAuthorityRefresh
} from './next-step-test-first-routing';
import { hasTestFirstExpectedRedDeclaration } from '../test-first/test-first-declaration';
import { readProjectValidationAuthority } from '../project-validation/authority';
import { ProjectValidationAuthorityError } from '../../core/project-validation-errors';
import {
    buildNextStepQualityChecklistSummary,
    markQualityChecklistReadinessStaleForWorkspace,
    readQualityChecklistReadiness,
    type NextStepQualityChecklistSummary
} from './next-step-quality-checklist-readiness';
import {
    mergeTaskOwnedMetadataRefreshFiles
} from './next-step-task-owned-metadata';
import {
    readPostDoneWorkspaceDriftDecision,
    readReadyFinalReportSummary,
    type NextStepFinalReportSummary
} from './next-step-closeout-status-readers';
import {
    evaluatePostReviewSourceMutationGuard,
    hasAuthenticatedFixNowDisposition,
    resolveAuthenticatedFixNowRemediationState,
    resolveOpenRemediationFixNowState,
    resolveRebuiltContextFixNowRemediationState,
    resolveUnchangedScopeFixNowRemediationState
} from './next-step-post-review-source-mutation-guard';
import {
    materializeSplitRequiredLatch,
    readSplitRequiredLatchEvidence,
    sanitizeScopeBudgetGuardSummary,
} from './next-step-split-required-latch';
import {
    resolveClassifyDecisionRoute,
    resolveCompletedCloseoutDecisionRoute,
    resolveFullSuiteDecisionRoute,
    resolveOptionalSkillSelectionDecisionRoute,
    resolvePendingOptionalSkillDecisionRoute,
    resolvePreGuardDecisionRoute,
    resolveStartupDecisionRoute,
    resolveTaskIdCaseMismatchDecisionRoute,
    resolveTaskQueueTerminalDecisionRoute,
    type NextStepDecisionRoutePayload
} from './next-step-decision-route-groups';
import {
    NEXT_STEP_DECISION_CHECKPOINT_PRECEDENCE,
    createAuthenticatedNextStepStateProjection,
    selectNextStepDecision,
    type AuthenticatedNextStepDecisionBinding,
    type NextStepDecisionCandidate,
    type NextStepDecisionCheckpoint,
    type NextStepDecisionKind
} from './next-step-decision-engine';
import {
    resolveReviewCycleGuardDecisionRoute,
    resolveScopeBudgetGuardDecisionRoute,
    resolveDeclaredValidationDecisionRoute,
    resolveTestFirstAuthorityRoute,
    resolveValidationAuthorityOperatorRoute,
    resolveFocusedRunBeforeChecklistRoute,
    resolveValidationDecisionRoute,
    EXACT_RECORDED_COMMAND_GUIDANCE,
    type NextStepGuardDecision
} from './next-step-validation-routes';
import {
    resolveActiveReviewLifecycleDecisionRoute,
    resolveContextPreparationLifecycleRoute,
    resolveCurrentCycleReviewReuseRoute,
    resolveDelegatedReadinessLifecycleRoute,
    resolveDelegatedReviewerIdentityBinding,
    resolveFindingsFollowUpLifecycleRoute,
    resolveReviewerHandoffInputAttemptRecoveryLifecycleRoute,
    resolveReviewerHandoffInputRebuildLifecycleRoute
} from './next-step-review-lifecycle-routes';
import {
    findRecordedReviewerHandoffInputRefusal,
    REVIEWER_HANDOFF_INPUT_ATTEMPT_GATES
} from './next-step-reviewer-handoff-inputs';
import {
    buildReviewCycleContinuationCommand,
    buildReviewCycleOperatorBlock,
    buildReviewCycleSplitDecisionCommand,
    materializeReviewCycleAutoSplitPrompt,
    readReviewCycleGuardEvaluation,
    type NextStepReviewCycleBlock
} from './next-step-review-cycle-guard';
import {
    buildCommand,
    buildGatePathCommandParts,
    buildBundleRelativePath,
    buildNavigatorCommand,
    buildProjectMemoryImpactCommand,
    formatNextStepInlineList,
    formatNextStepInlineValue,
    quoteCommandValue,
    toRepoDisplayPath
} from './next-step-command-formatters';
export { formatNextStepText } from './next-step-command-formatters';
import {
    buildCompleteReviewerLaunchCommand,
    buildPrepareReviewerLaunchCommand,
    buildRecordReviewOutputCorrectionInvocationCommand,
    buildRecordReviewOutputCorrectionTransportCommand,
    buildRecordReviewerDelegationStartedCommand,
    buildRecordReviewResultCommand, buildRecordFinishedReviewRecovery, buildPassedReviewRemediationRecovery,
    buildRecordReviewerInvocationCommand,
    buildRestartReviewCycleCommand, resolvePassedReviewRemediationOrigin, type ScopeChangeAfterReviewRecovery, resolveReviewedTreeUpstreamReadiness, reviewerFinishedBeforeWorkspaceChange,
    buildReviewRoutingCommand,
    buildScopedDiffCommand,
    buildTaskModePathCommandParts
} from './next-step-review-command-builders';
import { buildCoherentCycleRestartCommand } from '../completion/completion-reporting';
import { getReviewLifecycleGuard } from '../review/review-lifecycle-guard';
import { assertReviewTreeStateFresh } from '../review/review-tree-state';

/** Review-phase gates the review lifecycle guard refuses once the current cycle passed its review gate. */
const CLOSED_CYCLE_REVIEW_PHASE_GATES: ReadonlySet<string> = new Set([
    'build-review-context', 'record-review-routing', 'prepare-reviewer-launch', 'record-reviewer-delegation-started',
    'complete-reviewer-launch', 'record-reviewer-launch-failed', 'record-review-result', 'restart-review-cycle'
]);
/** Gates that verify the startup evidence files (handshake and shell smoke) before they act. */
const STARTUP_EVIDENCE_VERIFYING_GATES: ReadonlySet<string> = new Set(['classify-change', 'compile-gate', 'completion-gate']);
/**
 * Early refusals that hand the agent away from this task's lifecycle. Like the pre-config workflow-config refusal,
 * they carry no project-memory summary. The audit still validates existing impact evidence.
 */
const PROJECT_MEMORY_SUMMARY_FREE_GATES: ReadonlySet<string> = new Set([
    'task-id-casing', 'workflow-config-validation', 'split-required-latch', 'child-task'
]);
export type { NextStepQualityChecklistSummary } from './next-step-quality-checklist-readiness';
import {
    buildDocImpactCommandPlan,
    buildDocImpactCompatibilityHint,
    buildProjectMemoryNextStepSummary,
    buildStaleCompletionFailureDocCloseoutAllowance,
    readDocImpactProjectMemoryClaimConflicts,
    isProjectMemoryEvidenceCurrentForCloseout,
    readNextStepCloseoutTimelineSnapshot,
    readPreflightCycleReadiness,
    type NextStepProjectMemorySummary
} from './next-step-doc-closeout-readiness';
import {
    readCurrentGitWorkspaceSnapshot
} from '../scope/docs-only-delta-readiness';
import {
    createDeferredWorkspaceSnapshotRequest,
    resolveWorkspaceSnapshotRequest,
    type WorkspaceSnapshotRequest
} from '../workspace/workspace-snapshot-cache';
import {
    buildClassifyChangeCommand,
    withNextStepCommandWorkspaceReadSnapshot,
    buildCompileGateCommand,
    buildCompletionGateCommand,
    buildEnterTaskModeCommand,
    buildReviewPolicyAdoptionCommand,
    buildOrchestratorWorkRestartCommand,
    buildPostPreflightRulePackBindCommand,
    buildPostPreflightRulePackCommandForFiles,
    buildQualityChecklistInvocation,
    buildReviewContextCommand,
    getEffectiveDepthForPostPreflightRules,
    getPostPreflightRuleFileNames,
    getPreflightRefreshChangedFiles,
    getTaskModeDirtyWorkspaceBaselineCommandChangedFiles,
    getTaskModeDirtyWorkspaceBaselineChangedFiles,
    getTaskModeDirtyWorkspaceBaselineFileHashes,
    getTaskModePlannedChangedFiles,
    resolveAuthenticatedSplitCheckpointCommandScope
} from './next-step-lifecycle-command-builders';
import {
    isLatestCompletionCurrent,
    readCoherentCycleReadiness,
    readPendingPreflightRefresh,
    readFailedGateRecovery,
    readPostPreflightRulePackReadiness
} from './next-step-preflight-recovery';
import { readTimedOutIntermediateAttempt, resolveTimedOutIntermediateRoute } from './next-step-intermediate-timeout';
import { buildProjectMemoryReviewHint } from '../project-memory-impact/project-memory-review-hint';
import { readPersistedRemediationReviewContextRefusal } from '../../cli/commands/gate-flows/review-context/review-context-flow';
import { isCompletedLaunchOutputOlderThanPrepared } from '../../cli/commands/gate-review-handlers/result/review-result-output-safety';
import { readDependencyTimelineEvents } from '../../cli/commands/gate-review-handlers/result/review-dependency-timeline';
import {
    readCurrentProtectedScopeBeforePreflight
} from './next-step-protected-scope';
import {
    buildStrictDecompositionDecisionRequirement,
    resolveStrictDecompositionContinuationRoute,
    toStrictDecompositionFailedReviewState,
    hasAuthenticatedStrictSplitDecision
} from './next-step-strict-decomposition-routing';
import { getStrictDecompositionDecisionEvidence } from '../task-mode/strict-decomposition-decision';
import {
    createNextStepResolutionContext,
    type NextStepOptions,
    type NextStepResolutionContext
} from './next-step-resolution-context';
import {
    renderNextStepOutput
} from './next-step-output-rendering';
import type { NextStepRouteDecision } from './next-step-progress-invariant';
import {
    assertNextStepEffectExecutionComplete,
    assertNextStepEffectPlanHash,
    createNextStepEffectExecutor,
    createNextStepEffectPlanner,
    NextStepEffectPlanStaleError,
    type NextStepEffectController,
    type NextStepEffectPlan
} from './next-step-effects';
import { findRestorableReviewContexts, findReviewContextRecoveryCandidates, restoreReviewContextCopy } from '../review/review-artifact-recovery';
import { collectLostRecordedReviewEvidenceTypes, collectUnpassedRestartInvalidatedReviewTypes } from '../review-remediation/review-evidence-only-restart-scope';
import { hasAuthenticatedPassedReceiptForLostContext } from '../review-remediation/reviewed-tree-upstream-reviews';
import { withProtectedEntryScopeHint } from './next-step-protected-entry-hint';
import { resolveProtectedManifestEntry } from '../protected-control-plane/protected-manifest-guard';

export type NextStepStatus = 'BLOCKED' | 'READY' | 'DONE' | 'DECOMPOSED' | 'SPLIT_REQUIRED';

interface NextStepPresentationOptions extends NextStepOptions {
    onCloseoutCandidate?: () => void;
}

export interface NextStepCommand {
    label: string;
    command: string;
    test_plan_declaration?: TaskValidationDeclaration;
    execution_boundary?: 'agent' | 'operator';
}

export interface NextStepArtifactState {
    key: string;
    path: string;
    exists: boolean;
}

export type NextStepFullSuiteSummary = {
    note: string;
    recommended_timeout_seconds?: number | null;
    timeout_forecast_note?: string | null;
    performance_guidance_note?: string | null;
} & ({
    enabled: boolean;
    command: string;
    placement: FullSuiteValidationPlacement;
    config_path: string;
    config_source: 'effective_workflow_config' | 'task_test_selection' | 'project_command_reference';
} | {
    enabled: null;
    command: null;
    placement: null;
    config_path: null;
    config_source: 'unavailable_workflow_config';
});

export interface NextStepReviewSummary {
    required_reviews: string[];
    review_execution_policy_mode: EffectiveReviewExecutionPolicyMode;
    review_execution_policy_source: ReviewExecutionPolicySource;
    review_finding_policy_id: string;
    review_finding_policy_source: string;
    review_finding_policy_actions: {
        critical: string;
        high: string;
        medium: string;
        low: string;
        residual_risk: string;
    };
    launchable_review_types: string[];
    blocked_review_lanes: NextStepBlockedReviewLane[];
    failed_review_type: string | null;
    next_review_type: string | null;
    blocked_review_dependencies: string[];
    ordinary_doc_review_skips: { path: string; pattern: string }[];
    trust: ReviewTrustSummary | null;
    trust_note: string | null;
}

export interface NextStepBlockedReviewLane {
    review_type: string;
    blocked_by: string[];
    reason: string;
}

export type { NextStepFinalReportSummary } from './next-step-closeout-status-readers';
export type { NextStepProjectMemorySummary } from './next-step-doc-closeout-readiness';

export interface NextStepInvalidationImpactSummary {
    stale_artifact_classes: string[];
    affected_review_lanes: string[];
    minimal_recovery_chain: string[];
    reuse_candidates: string[];
}

export interface NextStepProfileSummary {
    task_selected_profile: string | null;
    profile_selection_source: string | null;
    effective_profile: string | null;
    effective_profile_source: string | null;
    runtime_active_profile: string | null;
    runtime_active_profile_source: string | null;
    task_decomposition_enabled: boolean | null;
    task_decomposition_configured: boolean | null;
    task_decomposition_provenance: string | null;
    requested_depth: number | null;
    effective_depth: number | null;
    depth_escalation_reason: string | null;
    total_forecast_tokens: number | null;
    effective_forecast_tokens: number | null;
    token_economy_active_for_depth: boolean | null;
}

export interface NextStepOptionalSkillSelectionSummary {
    artifact_path: string | null;
    artifact_present: boolean;
    artifact_violations: string[];
    timeline_invalid_json: boolean;
    current_policy_mode: string | null;
    policy_mode: string | null;
    decision: string | null;
    selection_phase: string;
    path_evidence_source: string;
    post_diff_self_check: boolean;
    selected_skill_ids: string[];
    selected_skill_sources: string[];
    selected_skill_details: Array<{
        id: string;
        pack: string | null;
        source: string;
        allowed_skill_path: string;
    }>;
    activated_skill_ids: string[];
    declined_skill_ids: string[];
    pending_activation_skill_ids: string[];
    recommended_missing_pack_ids: string[];
    as_is_reason: string | null;
    changed_paths: string[];
    changed_paths_count: number;
    visible_summary_line: string | null;
    activation_commands: string[];
    decline_commands: string[];
    skill_catalog_path: string | null;
    task_start_instruction: string;
}

export type {
    NextStepReviewCycleAutoSplitPrompt,
    NextStepReviewCycleBlock,
    NextStepReviewCycleLatestFailedReview
} from './next-step-review-cycle-guard';

export interface NextStepResult {
    schema_version: 1;
    task_id: string;
    generated_utc: string;
    navigator_command: string;
    status: NextStepStatus;
    next_gate: string | null;
    /** Only a discarded retained inspection can request a fresh invocation automatically. */
    retryable?: true;
    title: string;
    reason: string;
    commands: NextStepCommand[];
    missing_artifacts: NextStepArtifactState[];
    present_artifacts: NextStepArtifactState[];
    full_suite_validation: NextStepFullSuiteSummary;
    project_memory: NextStepProjectMemorySummary | null;
    review: NextStepReviewSummary;
    task_queue_status_contract: TaskQueueStatusContract;
    audit_status: TaskAuditSummaryResult['status'];
    profile: NextStepProfileSummary | null;
    markdown_working_plan: TaskModeMarkdownWorkingPlanMetadata | null;
    optional_skill_selection: NextStepOptionalSkillSelectionSummary | null;
    task_start_guidance: NextStepTaskStartGuidanceSummary | null;
    quality_checklist: NextStepQualityChecklistSummary | null;
    warnings: string[];
    invalidation_impact: NextStepInvalidationImpactSummary | null;
    known_non_blocking_signals: KnownNonBlockingSignal[];
    review_cycle_block: NextStepReviewCycleBlock | null;
    final_report: NextStepFinalReportSummary | null;
    /** Present only when the producing route marked an operator decision its gate name does not imply. */
    route_decision?: NextStepRouteDecision;
}


interface ArtifactSpec {
    key: string;
    path: string;
}

function normalizeReviewTypeValue(value: unknown): string | null {
    const reviewType = String(value || '').trim().toLowerCase();
    return reviewType || null;
}

function addNormalizedReviewTypes(target: Set<string>, value: unknown): void {
    if (Array.isArray(value)) {
        for (const entry of value) {
            const reviewType = normalizeReviewTypeValue(entry);
            if (reviewType) {
                target.add(reviewType);
            }
        }
        return;
    }
    if (typeof value === 'string') {
        for (const entry of value.split(',')) {
            const reviewType = normalizeReviewTypeValue(entry);
            if (reviewType) {
                target.add(reviewType);
            }
        }
        return;
    }
    if (isPlainRecord(value)) {
        for (const [key, enabled] of Object.entries(value)) {
            countNextStepWork('visit:next-step:event:661');
            if (enabled === true || isPlainRecord(enabled)) {
                const reviewType = normalizeReviewTypeValue(key);
                if (reviewType) {
                    target.add(reviewType);
                }
            }
        }
    }
}

function readLatestReviewGateOverrideSkippedReviewTypes(eventsRoot: string, taskId: string): Set<string> {
    const timelinePath = path.join(eventsRoot, `${taskId}.jsonl`);
    const indexed = readInvocationVerifiedEventIndex(timelinePath, taskId);
    const orderedEvents = indexed ? selectVerifiedEvents(indexed, ['REVIEW_GATE_PASSED', 'REVIEW_GATE_PASSED_WITH_OVERRIDE'], { trimmed: true, ordered: true })
        : readImmutableOrderedTaskEvents(timelinePath).events;
    for (let index = orderedEvents.length - 1; index >= 0; index -= 1) {
        countNextStepWork('visit:next-step:event:674');
        const event = orderedEvents[index];
        const eventType = String(event.event_type || '').trim();
        if (eventType !== 'REVIEW_GATE_PASSED' && eventType !== 'REVIEW_GATE_PASSED_WITH_OVERRIDE') {
            continue;
        }
        if (eventType !== 'REVIEW_GATE_PASSED_WITH_OVERRIDE') {
            return new Set();
        }
        const details = isPlainRecord(event.details) ? event.details : {};
        const attestation = isPlainRecord(details.review_authorship_attestation)
            ? details.review_authorship_attestation
            : {};
        const skippedReviewTypes = new Set<string>();
        addNormalizedReviewTypes(skippedReviewTypes, details.skip_reviews);
        addNormalizedReviewTypes(skippedReviewTypes, details.skipped_review_types);
        addNormalizedReviewTypes(skippedReviewTypes, attestation.skipped_review_types);
        return skippedReviewTypes;
    }
    return new Set();
}

function readLastCompilePlanDriftExtraFiles(options: {
    repoRoot: string;
    reviewsRoot: string;
    eventsRoot: string;
    taskId: string;
    preflight: Record<string, unknown> | null;
    preflightPath: string;
    preflightSha256: string | null;
    taskMode: Record<string, unknown> | null;
    taskModePath: string;
}): string[] {
    let evidence: unknown = null;
    try {
        evidence = readReviewArtifactJsonFile(path.join(options.reviewsRoot, `${options.taskId}-compile-gate.json`));
    } catch {
        return [];
    }
    if (!isPlainRecord(evidence) || evidence.status !== 'FAILED' || evidence.outcome !== 'FAIL'
        || evidence.event_source !== 'compile-gate' || !isPlainRecord(evidence.plan_drift)) return [];
    const drift = evidence.plan_drift;
    if (drift.status !== 'REPLAN_REQUIRED' || !Array.isArray(drift.extra_files)
        || !drift.extra_files.every(file => typeof file === 'string')) return [];
    const plan = isPlainRecord(options.taskMode?.plan) ? options.taskMode.plan : null;
    const planSha256 = String(plan?.plan_sha256 || '').trim().toLowerCase();
    const taskModeSha256 = fileSha256(options.taskModePath);
    if (!options.preflightSha256 || !taskModeSha256 || !/^[a-f0-9]{64}$/u.test(planSha256)
        || drift.plan_sha256 !== planSha256) return [];
    const matchesCurrentPath = (value: unknown, expectedPath: string): boolean => {
        if (typeof value !== 'string' || !value.trim()) return false;
        try {
            const resolved = resolvePathInsideRepo(value, options.repoRoot);
            return !!resolved && path.relative(path.resolve(expectedPath), resolved) === '';
        } catch {
            return false;
        }
    };
    const matchesCurrentBindings = (candidate: Record<string, unknown> | null): boolean => {
        const taskMode = isPlainRecord(candidate?.task_mode) ? candidate.task_mode : null;
        const boundPlan = isPlainRecord(taskMode?.plan) ? taskMode.plan : null;
        return candidate?.task_id === options.taskId
            && matchesCurrentPath(candidate.preflight_path, options.preflightPath)
            && candidate.preflight_hash_sha256 === options.preflightSha256
            && matchesCurrentPath(taskMode?.evidence_path, options.taskModePath)
            && taskMode?.evidence_hash === taskModeSha256
            && boundPlan?.plan_sha256 === planSha256;
    };
    if (!matchesCurrentBindings(evidence)) return [];

    const bindingEvents: Readonly<Record<string, unknown>>[] = [];
    const inspection = inspectTaskEventFile(path.join(options.eventsRoot, `${options.taskId}.jsonl`), options.taskId, {
        onIntegrityEvent: (event) => {
            if (['TASK_MODE_ENTERED', 'COMPILE_GATE_PASSED', 'COMPILE_GATE_FAILED'].includes(String(event.event_type))) {
                bindingEvents.push(event);
            }
        }
    });
    if (!['PASS', 'PASS_WITH_LEGACY_PREFIX'].includes(inspection.status)) return [];
    const taskModeEntry = bindingEvents.filter(event => (countNextStepWork('visit:next-step:event:753'), event.event_type === 'TASK_MODE_ENTERED')).at(-1);
    const lastCompile = bindingEvents.filter(event => (countNextStepWork('visit:next-step:event:754'), event.event_type !== 'TASK_MODE_ENTERED')).at(-1);
    const entryIntegrity = isPlainRecord(taskModeEntry?.integrity) ? taskModeEntry.integrity : null;
    const compileIntegrity = isPlainRecord(lastCompile?.integrity) ? lastCompile.integrity : null;
    const entryDetails = isPlainRecord(taskModeEntry?.details) ? taskModeEntry.details : null;
    const compileDetails = isPlainRecord(lastCompile?.details) ? lastCompile.details : null;
    const recordedDrift = isPlainRecord(compileDetails?.plan_drift) ? compileDetails.plan_drift : null;
    if (!entryIntegrity || !compileIntegrity
        || taskModeEntry?.actor !== 'gate' || lastCompile?.actor !== 'gate'
        || Number(compileIntegrity.task_sequence) <= Number(entryIntegrity.task_sequence)
        || lastCompile?.event_type !== 'COMPILE_GATE_FAILED'
        || !matchesCurrentPath(entryDetails?.artifact_path, options.taskModePath)
        || entryDetails?.plan_sha256 !== planSha256
        || !matchesCurrentBindings(compileDetails)
        || recordedDrift?.status !== 'REPLAN_REQUIRED' || recordedDrift.plan_sha256 !== planSha256
        || JSON.stringify(recordedDrift.extra_files) !== JSON.stringify(drift.extra_files)) return [];

    const current = new Set(Array.isArray(options.preflight?.changed_files) ? options.preflight.changed_files.map(String) : []);
    const extra = drift.extra_files as string[];
    // A drift hint must still describe the authenticated compile in this task entry and scope.
    return extra.length > 0 && extra.every(file => current.has(file)) ? extra : [];
}

function readLatestTaskEventSequence(
    eventsRoot: string,
    taskId: string,
    eventTypes: readonly string[],
    ignoreEvent?: (event: Readonly<Record<string, unknown>>) => boolean
): number | null {
    const expectedTypes = new Set(eventTypes.map((eventType) => String(eventType || '').trim().toUpperCase()));
    const timelinePath = path.join(eventsRoot, `${taskId}.jsonl`);
    const indexed = readInvocationVerifiedEventIndex(timelinePath, taskId);
    const orderedEvents = indexed ? selectVerifiedEvents(indexed, [...expectedTypes], { normalized: true, ordered: true })
        : readImmutableOrderedTaskEvents(timelinePath).events;
    for (let index = orderedEvents.length - 1; index >= 0; index -= 1) {
        countNextStepWork('visit:next-step:event:784');
        const event = orderedEvents[index];
        const eventType = String(event.event_type || '').trim().toUpperCase();
        if (!expectedTypes.has(eventType)) continue;
        if (ignoreEvent?.(event)) return null;
        const sequence = Number(event.sequence);
        return Number.isInteger(sequence) ? sequence : indexed
            ? indexed.ordered === indexed.events ? verifiedEventPosition(event)! : indexed.ordered.indexOf(event)
            : index;
    }
    return null;
}

/** A consumed launch must not be sent back to record-review-result merely because the workspace changed. */
function completedLaunchHasRecordedResult(options: {
    eventsRoot: string; taskId: string; reviewType: string;
    launch: Pick<ReturnType<typeof getCurrentReviewerLaunchArtifactEvidenceForInvocation>,
        'state' | 'sha256' | 'reviewContextSha256' | 'reviewerIdentity'>;
}): boolean {
    const { eventsRoot, taskId, reviewType, launch } = options;
    if (launch.state !== 'launched' || !launch.sha256 || !launch.reviewContextSha256 || !launch.reviewerIdentity) return false;
    const invocations = new Map<string, { sequence: number; tree: string }>();
    let recorded = false;
    const inspection = inspectTaskEventFile(path.join(eventsRoot, `${taskId}.jsonl`), taskId, {
        onIntegrityEvent: event => {
            const details = isPlainRecord(event.details) ? event.details : null;
            const integrity = isPlainRecord(event.integrity) ? event.integrity : null;
            const sequence = Number(integrity?.task_sequence);
            const hash = String(integrity?.event_sha256 || '');
            if (event.task_id !== taskId || details?.task_id !== taskId || details.review_type !== reviewType
                || details.reviewer_identity !== launch.reviewerIdentity
                || details.review_context_sha256 !== launch.reviewContextSha256
                || !Number.isInteger(sequence) || !/^[a-f0-9]{64}$/u.test(hash)) return;
            if (event.event_type === 'REVIEWER_INVOCATION_ATTESTED' && event.actor === 'orchestrator'
                && event.outcome === 'INFO' && details.reviewer_launch_artifact_sha256 === launch.sha256
                && /^[a-f0-9]{64}$/u.test(String(details.review_tree_state_sha256 || ''))) {
                invocations.set(hash, { sequence, tree: String(details.review_tree_state_sha256) });
            } else if (event.event_type === 'REVIEW_RECORDED' && event.actor === 'gate' && event.outcome === 'PASS') {
                const provenance = isPlainRecord(details.reviewer_provenance) ? details.reviewer_provenance : null;
                const invocation = invocations.get(String(provenance?.event_sha256 || ''));
                if (invocation && provenance?.task_sequence === invocation.sequence && sequence > invocation.sequence
                    && details.review_tree_state_sha256 === invocation.tree
                    && /^[a-f0-9]{64}$/u.test(String(details.receipt_sha256 || ''))) recorded = true;
            }
        }
    });
    return ['PASS', 'PASS_WITH_LEGACY_PREFIX'].includes(inspection.status) && recorded;
}

function hasPassedCompletionBeforeNoOpEvent(eventsRoot: string, taskId: string, noOpEventSha256: string): boolean {
    const events = readTaskTimelineJsonlEntries(path.join(eventsRoot, `${taskId}.jsonl`))
        .map((entry) => (countNextStepWork('visit:next-step:event:796'), entry.record))
        .filter((record): record is Readonly<Record<string, unknown>> => (countNextStepWork('visit:next-step:event:796'), record !== null));
    const noOpIndex = events.findIndex((event) => (countNextStepWork('visit:next-step:event:799'), event.event_type === 'NO_OP_RECORDED'
        && isPlainRecord(event.integrity)
        && event.integrity.event_sha256 === noOpEventSha256));
    if (noOpIndex < 0) {
        return false;
    }
    let taskEntryIndex = -1;
    for (let index = 0; index < noOpIndex; index += 1) {
        if (events[index].event_type === 'TASK_MODE_ENTERED') {
            taskEntryIndex = index;
        }
    }
    let latestCompletion: string | null = null;
    for (let index = taskEntryIndex + 1; index < noOpIndex; index += 1) {
        const eventType = String(events[index].event_type || '');
        if (eventType === 'COMPLETION_GATE_PASSED' || eventType === 'COMPLETION_GATE_FAILED') {
            latestCompletion = eventType;
        }
    }
    return taskEntryIndex >= 0 && latestCompletion === 'COMPLETION_GATE_PASSED';
}

function fileExists(filePath: string): boolean {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
}

function fullSuiteFailedTimeoutRetryAvailable(
    artifact: Record<string, unknown> | null,
    forecast: { recommended_timeout_seconds?: unknown; configured_timeout_seconds?: unknown } | null
): boolean {
    if (!isPlainRecord(artifact) || artifact.status !== 'FAILED' || artifact.timed_out !== true || !forecast) {
        return false;
    }

    const recommendedTimeoutSeconds = Number(forecast.recommended_timeout_seconds);
    if (!Number.isFinite(recommendedTimeoutSeconds) || recommendedTimeoutSeconds <= 0) {
        return false;
    }

    const artifactForecast = isPlainRecord(artifact.timeout_forecast) ? artifact.timeout_forecast : null;
    const priorConfiguredTimeoutSeconds = Number(artifactForecast?.configured_timeout_seconds);
    if (Number.isFinite(priorConfiguredTimeoutSeconds) && priorConfiguredTimeoutSeconds > 0) {
        return recommendedTimeoutSeconds > priorConfiguredTimeoutSeconds;
    }

    const durationMs = Number(artifact.duration_ms);
    return Number.isFinite(durationMs) && durationMs > 0 && recommendedTimeoutSeconds * 1000 > durationMs;
}

function getFullSuiteTimeoutPolicy(artifact: Record<string, unknown> | null): Record<string, unknown> | null {
    return isPlainRecord(artifact?.timeout_policy) ? artifact.timeout_policy : null;
}

function fullSuiteCycleBindingMatches(left: Record<string, unknown> | null, right: Record<string, unknown> | null): boolean {
    if (!left || !right) {
        return false;
    }
    const leftPreflightPath = normalizePath(left.preflight_path || '');
    const rightPreflightPath = normalizePath(right.preflight_path || '');
    const leftPreflightSha = String(left.preflight_sha256 || '').trim().toLowerCase();
    const rightPreflightSha = String(right.preflight_sha256 || '').trim().toLowerCase();
    const leftCompileTimestamp = String(left.compile_gate_timestamp || '').trim();
    const rightCompileTimestamp = String(right.compile_gate_timestamp || '').trim();
    return !!leftPreflightPath
        && leftPreflightPath === rightPreflightPath
        && !!leftPreflightSha
        && leftPreflightSha === rightPreflightSha
        && !!leftCompileTimestamp
        && leftCompileTimestamp === rightCompileTimestamp;
}

function hasFullSuiteTimeoutWarningLifecyclePolicy(
    repoRoot: string,
    taskId: string,
    artifact: Record<string, unknown> | null
): boolean {
    const artifactCycleBinding = isPlainRecord(artifact?.cycle_binding) ? artifact.cycle_binding : null;
    if (!artifactCycleBinding) {
        return false;
    }
    const taskEventPath = path.join(
        joinOrchestratorPath(repoRoot, path.join('runtime', 'task-events')),
        `${taskId}.jsonl`
    );
    const orderedEvents = readImmutableOrderedTaskEvents(taskEventPath);
    return countNextStepArrayCopy('visit:next-step:copy:884', countNextStepArrayCopy('visit:next-step:copy:884', [...orderedEvents.events]).reverse()).some((event: TaskAuditEvent) => {
        countNextStepWork('visit:next-step:event:884');
        if (String(event.event_type || '').trim() !== 'FULL_SUITE_VALIDATION_WARNED') {
            return false;
        }
        if (String(event.outcome || '').trim().toUpperCase() !== 'WARN') {
            return false;
        }
        const details = isPlainRecord(event.details) ? event.details : null;
        const lifecycleTimeoutPolicy = isPlainRecord(details?.timeout_policy) ? details.timeout_policy : null;
        const lifecycleCycleBinding = isPlainRecord(details?.cycle_binding) ? details.cycle_binding : null;
        return !!lifecycleTimeoutPolicy
            && lifecycleTimeoutPolicy.timeout_blocker === false
            && lifecycleTimeoutPolicy.warning_only_continuation === true
            && fullSuiteCycleBindingMatches(artifactCycleBinding, lifecycleCycleBinding);
    });
}

interface FullSuiteTimeoutRepairTaskProposal {
    suggestedTaskId: string | null;
    summary: string | null;
    repeatedBlockerAnalysis: string | null;
}

function getFullSuiteTimeoutRepairTaskProposal(
    timeoutPolicy: Record<string, unknown> | null
): FullSuiteTimeoutRepairTaskProposal {
    const proposal = isPlainRecord(timeoutPolicy?.repair_task_proposal)
        ? timeoutPolicy.repair_task_proposal
        : null;
    if (!proposal) {
        return {
            suggestedTaskId: null,
            summary: null,
            repeatedBlockerAnalysis: null
        };
    }
    const taskId = String(proposal.suggested_task_id || '').trim();
    const title = String(proposal.title || '').trim();
    const area = String(proposal.area || '').trim();
    const rationale = String(proposal.rationale || '').trim();
    const summary = [
        taskId ? `id=${taskId}` : null,
        title ? `title=${title}` : null,
        area ? `area=${area}` : null,
        rationale ? `rationale=${rationale}` : null
    ].filter(Boolean).join('; ') || null;
    const repeatedBlocker = isPlainRecord(timeoutPolicy?.repeated_blocker_analysis)
        ? timeoutPolicy.repeated_blocker_analysis
        : null;
    const repeatedBlockerAnalysis = repeatedBlocker?.status === 'REPEATED_BLOCKER'
        ? [
            `source_task_id=${String(repeatedBlocker.source_task_id || '').trim() || '<missing>'}`,
            `observed_task_id=${String(repeatedBlocker.observed_task_id || '').trim() || '<missing>'}`,
            `matched_ancestor_task_id=${String(repeatedBlocker.matched_ancestor_task_id || '').trim() || '<missing>'}`,
            `fingerprint=${String(repeatedBlocker.blocker_fingerprint_sha256 || '').trim() || '<missing>'}`,
            `gate=${String(repeatedBlocker.gate || '').trim() || '<missing>'}`,
            `failure_class=${String(repeatedBlocker.failure_class || '').trim() || '<missing>'}`,
            `required_resolution=${String(repeatedBlocker.required_resolution || '').trim() || '<missing>'}`
        ].join('; ')
        : null;
    return {
        suggestedTaskId: taskId || null,
        summary,
        repeatedBlockerAnalysis
    };
}

function isFullSuiteTimeoutRepairTaskMaterialized(
    repoRoot: string,
    reviewsRoot: string,
    taskEntries: Map<string, TaskQueueEntry>,
    proposal: FullSuiteTimeoutRepairTaskProposal,
    taskId: string,
    fullSuiteArtifactPath: string
): boolean {
    if (!proposal.suggestedTaskId) {
        return false;
    }
    const decomposition = resolveFullSuiteRepairDecompositionState(
        repoRoot,
        taskId,
        { allowCompletedChildren: true }
    );
    if (
        !decomposition.ready
        || decomposition.child_task_ids.some((childTaskId) => !taskEntries.has(childTaskId))
    ) {
        return false;
    }
    return readFullSuiteRepairTaskMaterializationEvidence({
        repoRoot,
        reviewsRoot,
        taskId,
        fullSuiteArtifactPath,
        childTaskId: null,
        childTaskIds: decomposition.child_task_ids
    }).materialized;
}

function isFullSuiteWarningOnlyContinuationArtifact(
    artifact: Record<string, unknown> | null,
    currentCycle: boolean,
    lifecycleGatePassed: boolean,
    lifecycleWarningPolicyPresent: boolean
): boolean {
    const timeoutPolicy = getFullSuiteTimeoutPolicy(artifact);
    return currentCycle
        && lifecycleGatePassed
        && lifecycleWarningPolicyPresent
        && artifact?.status === 'WARNED'
        && artifact.timed_out === true
        && timeoutPolicy?.timeout_blocker === false
        && timeoutPolicy.warning_only_continuation === true;
}

function isFullSuiteLifecyclePassArtifactAccepted(
    artifact: Record<string, unknown> | null,
    currentCycle: boolean,
    lifecycleGatePassed: boolean
): boolean {
    if (!currentCycle || !lifecycleGatePassed) {
        return false;
    }
    if (artifact?.status === 'WARNED' && artifact.timed_out === true) {
        return false;
    }
    return true;
}

function isFullSuiteTimeoutBlockerExhaustedArtifact(
    artifact: Record<string, unknown> | null,
    currentCycle: boolean
): boolean {
    const timeoutPolicy = getFullSuiteTimeoutPolicy(artifact);
    const status = String(artifact?.status || '').trim();
    return currentCycle
        && (status === 'FAILED' || status === 'WARNED')
        && artifact?.timed_out === true
        && timeoutPolicy?.timeout_blocker !== false
        && timeoutPolicy?.attempts_exhausted === true;
}

interface FullSuiteManualRetryEvidence {
    available: boolean;
    reason: string | null;
}

interface FullSuiteTargetedDiagnosticEvidence {
    available: boolean;
    reason: string | null;
}

function readFullSuiteManualRetryEvidence(options: {
    repoRoot: string;
    taskId: string;
    fullSuiteArtifact: Record<string, unknown> | null;
    fullSuiteArtifactPath: string;
    preflightSha256: string | null;
    currentFailedFullSuite: boolean;
}): FullSuiteManualRetryEvidence {
    if (!options.currentFailedFullSuite || !isPlainRecord(options.fullSuiteArtifact)) {
        return { available: false, reason: null };
    }
    const evidencePath = joinOrchestratorPath(
        options.repoRoot,
        path.join('runtime', 'manual-validation', options.taskId, 'full-suite-retry-evidence.json')
    );
    if (!fileExists(evidencePath)) {
        return { available: false, reason: null };
    }
    let evidence: Record<string, unknown>;
    try {
        const parsed = JSON.parse(readInvocationTextFile(evidencePath)) as unknown;
        if (!isPlainRecord(parsed)) {
            return { available: false, reason: null };
        }
        evidence = parsed;
    } catch {
        return { available: false, reason: null };
    }
    if (String(evidence.task_id || '').trim() !== options.taskId) {
        return { available: false, reason: null };
    }
    const allowedReasonKinds = new Set(['transient', 'out_of_scope', 'harness', 'focused_pass_after_failure']);
    const reasonKind = String(evidence.reason_kind || '').trim();
    if (!allowedReasonKinds.has(reasonKind)) {
        return { available: false, reason: null };
    }
    const expectedFailureArtifactSha256 = String(fileSha256(options.fullSuiteArtifactPath) || '').trim().toLowerCase();
    if (!expectedFailureArtifactSha256) {
        return { available: false, reason: null };
    }
    if (String(evidence.full_suite_failure_artifact_sha256 || '').trim().toLowerCase() !== expectedFailureArtifactSha256) {
        return { available: false, reason: null };
    }
    const expectedPreflightSha256 = String(options.preflightSha256 || '').trim().toLowerCase();
    if (!expectedPreflightSha256 || String(evidence.preflight_sha256 || '').trim().toLowerCase() !== expectedPreflightSha256) {
        return { available: false, reason: null };
    }
    const focusedValidation = isPlainRecord(evidence.focused_validation)
        ? evidence.focused_validation
        : null;
    const focusedCommand = String(focusedValidation?.command || '').trim();
    if (!focusedCommand) {
        return { available: false, reason: null };
    }
    const focusedStatus = String(focusedValidation?.status || '').trim().toUpperCase();
    const focusedExitCode = focusedValidation?.exit_code;
    const focusedExitCodePresent = Object.prototype.hasOwnProperty.call(focusedValidation || {}, 'exit_code');
    const focusedExitCodePassed = focusedExitCodePresent
        && typeof focusedExitCode === 'number'
        && Number.isInteger(focusedExitCode)
        && focusedExitCode === 0;
    const focusedStatusFailed = focusedStatus === 'FAILED' || focusedStatus === 'FAIL' || focusedStatus === 'ERROR';
    const focusedStatusPassed = focusedStatus === 'PASSED' || focusedStatus === 'PASS';
    const focusedExitCodeContradictsPass = focusedExitCodePresent && !focusedExitCodePassed;
    const focusedPassed = !focusedStatusFailed && !focusedExitCodeContradictsPass && (focusedExitCodePassed || focusedStatusPassed);
    if (!focusedPassed) {
        return { available: false, reason: null };
    }
    const reason = `Evidence: ${normalizePath(evidencePath)}; reason_kind=${reasonKind}${focusedCommand ? `; focused_command=${focusedCommand}` : ''}.`;
    return { available: true, reason };
}

function readFullSuiteTargetedDiagnosticEvidence(options: {
    eventsRoot: string;
    taskId: string;
    currentFailedFullSuite: boolean;
}): FullSuiteTargetedDiagnosticEvidence {
    if (!options.currentFailedFullSuite) {
        return { available: false, reason: null };
    }
    const timelinePath = path.join(options.eventsRoot, `${options.taskId}.jsonl`);
    const events = readImmutableOrderedTaskEvents(timelinePath).events;
    const failedIndex = findLatestCurrentTaskEventIndex(events, options.taskId, 'FULL_SUITE_VALIDATION_FAILED');
    if (failedIndex < 0) {
        return { available: false, reason: null };
    }
    for (let index = events.length - 1; index > failedIndex; index -= 1) {
        countNextStepWork('visit:next-step:event:1122');
        const event = events[index];
        if (String(event.task_id || '').trim() !== options.taskId) {
            continue;
        }
        if (String(event.event_type || '') !== 'INTERMEDIATE_COMMAND_RUN') {
            continue;
        }
        if (!isPassedIntermediateCommandEvent(event)) {
            continue;
        }
        const details = isPlainRecord(event.details) ? event.details : {};
        const artifactPath = String(details.artifact_path || '').trim();
        const commandSource = String(details.command_source || '').trim();
        const command = String(details.command || '').trim();
        const evidenceParts = [
            artifactPath ? `artifact=${normalizePath(artifactPath)}` : null,
            commandSource ? `command_source=${commandSource}` : null,
            command ? `command=${command}` : null
        ].filter((part): part is string => !!part);
        const reason = evidenceParts.length > 0
            ? `Evidence: ${evidenceParts.join('; ')}.`
            : null;
        return { available: true, reason };
    }
    return { available: false, reason: null };
}

function findLatestCurrentTaskEventIndex(
    events: TaskAuditEvent[],
    taskId: string,
    eventType: string
): number {
    for (let index = events.length - 1; index >= 0; index -= 1) {
        countNextStepWork('visit:next-step:event:1155');
        const event = events[index];
        if (
            String(event.task_id || '').trim() === taskId
            && String(event.event_type || '') === eventType
        ) {
            return index;
        }
    }
    return -1;
}


function resolveBundleRootForNextStep(repoRoot: string): string {
    const sourceCheckoutBundleRoot = path.resolve(repoRoot);
    return fs.existsSync(path.join(sourceCheckoutBundleRoot, 'bin', 'garda.js'))
        ? sourceCheckoutBundleRoot
        : path.join(sourceCheckoutBundleRoot, resolveBundleNameForTarget(repoRoot));
}

function artifactState(repoRoot: string, specs: ArtifactSpec[]): {
    present: NextStepArtifactState[];
    missing: NextStepArtifactState[];
} {
    const states = specs.map((spec) => ({
        key: spec.key,
        path: toRepoDisplayPath(repoRoot, spec.path),
        exists: fileExists(spec.path)
    }));
    return {
        present: states.filter((state) => state.exists),
        missing: states.filter((state) => !state.exists)
    };
}

function getGateStatus(summary: TaskAuditSummaryResult, gateName: string): GateOutcome['status'] | null {
    return summary.gates.find((gate) => gate.gate === gateName)?.status || null;
}

function isGatePassed(summary: TaskAuditSummaryResult, gateName: string): boolean {
    return getGateStatus(summary, gateName) === 'PASS';
}

function hasZeroDiffNoReviewableScopeSuppression(
    preflight: Record<string, unknown> | null,
    requiredReviewTypes: string[]
): boolean {
    return !!preflight
        && requiredReviewTypes.length === 0
        && isFullSuiteNotRequiredForZeroDiffNoReviewableScope(preflight);
}

function preflightRequiresAuditedNoOp(preflight: Record<string, unknown> | null): boolean {
    if (!preflight || !isPlainRecord(preflight.zero_diff_guard)) {
        return false;
    }
    const zeroDiffGuard = preflight.zero_diff_guard;
    return zeroDiffGuard.zero_diff_detected === true
        && zeroDiffGuard.completion_requires_audited_no_op === true;
}

type ReviewExecutionPolicySource = 'preflight' | 'task_profile' | 'workflow_config' | 'workflow_config_fallback';

function hasPreflightReviewPolicyMode(preflight: Record<string, unknown> | null): boolean {
    return !!preflight
        && isPlainRecord(preflight.review_execution_policy)
        && Object.prototype.hasOwnProperty.call(preflight.review_execution_policy, 'mode');
}

function resolveReviewPolicy(
    preflight: Record<string, unknown> | null,
    workflowPolicy: ResolvedReviewExecutionPolicyConfig,
    frozenPolicy?: FrozenReviewExecutionPolicyBinding | null
): {
    mode: EffectiveReviewExecutionPolicyMode;
    source: ReviewExecutionPolicySource;
} {
    const frozenCurrentContract = !!frozenPolicy && (
        Object.prototype.hasOwnProperty.call(frozenPolicy, 'review_dependency_graph')
        || Object.prototype.hasOwnProperty.call(frozenPolicy, 'full_suite_validation')
    );
    if (hasPreflightReviewPolicyMode(preflight)) {
        const mode = resolveReviewExecutionPolicyModeFromPreflight(preflight);
        if (frozenCurrentContract && mode !== frozenPolicy.mode) {
            throw new Error(
                `Preflight review execution policy mode '${mode}' does not match frozen task profile mode '${frozenPolicy.mode}'.`
            );
        }
        return {
            mode,
            source: 'preflight'
        };
    }
    if (!preflight && frozenCurrentContract) {
        return {
            mode: frozenPolicy.mode,
            source: 'task_profile'
        };
    }
    if (frozenCurrentContract) {
        throw new Error(
            'Preflight review execution policy is required by the frozen task profile; refusing live workflow fallback.'
        );
    }
    return {
        mode: workflowPolicy.mode,
        source: workflowPolicy.configured ? 'workflow_config' : 'workflow_config_fallback'
    };
}

function resolveFrozenReviewExecutionPolicyBinding(
    taskMode: Record<string, unknown> | null
): FrozenReviewExecutionPolicyBinding | null {
    const profileSnapshot = isPlainRecord(taskMode?.profile_policy_snapshot)
        ? taskMode.profile_policy_snapshot
        : null;
    return profileSnapshot && isPlainRecord(profileSnapshot.review_execution_policy)
        ? profileSnapshot.review_execution_policy as unknown as FrozenReviewExecutionPolicyBinding
        : null;
}

function resolveTimelineBoundReviewDependencyGraph(
    eventsRoot: string,
    taskId: string,
    preflight: Record<string, unknown> | null,
    replacedPreflight?: { repoRoot: string; preflightPath: string }
): EffectiveReviewSnapshot['review_dependency_graph'] | undefined {
    if (!preflight?.effective_review_snapshot) {
        return undefined;
    }
    const timelinePath = path.join(eventsRoot, `${taskId}.jsonl`);
    const indexed = readInvocationVerifiedEventIndex(timelinePath, taskId);
    const timeline = indexed ? selectVerifiedEvents(indexed, ['PREFLIGHT_CLASSIFIED'], { normalized: true, ordered: true })
        : readImmutableOrderedTaskEvents(timelinePath).events;
    let latestPreflightEvent: (typeof timeline)[number] | undefined;
    for (let index = timeline.length - 1; index >= 0; index -= 1) {
        countNextStepWork('visit:next-step:event:1286');
        const event = timeline[index];
        if (String(event.event_type || '').trim().toUpperCase() === 'PREFLIGHT_CLASSIFIED') {
            latestPreflightEvent = event;
            break;
        }
    }
    const eventDetails = isPlainRecord(latestPreflightEvent?.details)
        ? latestPreflightEvent.details
        : null;
    const eventSnapshot = eventDetails?.effective_review_snapshot;
    if (!eventSnapshot) {
        throw new Error(
            'Latest PREFLIGHT_CLASSIFIED timeline event is missing the effective review snapshot binding.'
        );
    }
    const preflightSnapshot = preflight.effective_review_snapshot;
    const eventViolations = getEffectiveReviewSnapshotViolations(eventSnapshot);
    const preflightViolations = getEffectiveReviewSnapshotViolations(preflightSnapshot);
    if (eventViolations.length > 0 || preflightViolations.length > 0) {
        throw new Error(
            `Current-cycle effective review snapshot binding is invalid: ${[
                ...eventViolations,
                ...preflightViolations
            ].join('; ')}`
        );
    }
    const eventSnapshotRecord = eventSnapshot as EffectiveReviewSnapshot;
    const preflightSnapshotRecord = preflightSnapshot as EffectiveReviewSnapshot;
    if (eventSnapshotRecord.snapshot_sha256 !== preflightSnapshotRecord.snapshot_sha256) {
        // A real older copy has a valid snapshot hash but not the classified bytes. It is never current: leave the
        // binding unresolved so the lost-preflight recovery (retained snapshot) takes over instead of a dead end.
        // readLostPreflightSnapshot is non-null only when the current bytes differ from the authenticated
        // output_sha256 of the latest PREFLIGHT_CLASSIFIED event and a retained snapshot proves the classification.
        if (replacedPreflight && readLostPreflightSnapshot(replacedPreflight.repoRoot, taskId, replacedPreflight.preflightPath)) {
            return undefined;
        }
        throw new Error(
            'Preflight effective review snapshot does not match the latest PREFLIGHT_CLASSIFIED timeline binding.'
        );
    }
    return eventSnapshotRecord.review_dependency_graph;
}

function resolveTaskQueueCaseMismatch(taskEntries: Map<string, TaskQueueEntry>, taskId: string): string | null {
    const normalizedTaskId = taskId.toLowerCase();
    for (const entryTaskId of taskEntries.keys()) {
        countNextStepWork('visit:next-step:event:1325');
        if (entryTaskId !== taskId && entryTaskId.toLowerCase() === normalizedTaskId) {
            return entryTaskId;
        }
    }
    return null;
}

function parseOptionalNumberField(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) {
            return null;
        }
        const parsed = Number(trimmed);
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
}

function readWorkflowConfigRecordForNextStep(repoRoot: string): Record<string, unknown> | null {
    const workflowConfigPath = resolveWorkflowConfigPath(repoRoot);
    assertWorkflowTransactionReadable(path.dirname(path.dirname(path.dirname(workflowConfigPath))));
    if (!fileExists(workflowConfigPath)) {
        return null;
    }

    let workflowConfig: unknown;
    try {
        workflowConfig = JSON.parse(readInvocationTextFile(workflowConfigPath));
    } catch (error: unknown) {
        throw new Error(
            `Workflow config at '${toRepoDisplayPath(repoRoot, workflowConfigPath)}' is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
        );
    }
    if (!isPlainRecord(workflowConfig)) {
        throw new Error(
            `Workflow config at '${toRepoDisplayPath(repoRoot, workflowConfigPath)}' must be a JSON object.`
        );
    }
    return workflowConfig;
}

function resolveReviewExecutionPolicyForNextStep(
    workflowConfig: Record<string, unknown> | null
): ResolvedReviewExecutionPolicyConfig {
    return resolveEffectiveReviewExecutionPolicyConfigFromWorkflowConfig(
        workflowConfig,
        LEGACY_REVIEW_EXECUTION_POLICY_MODE
    );
}

function readScopeBudgetGuardEvaluation(
    repoRoot: string,
    preflight: Record<string, unknown> | null,
    profileSummary: NextStepProfileSummary | null,
    requiredReviewTypes: string[]
): ScopeBudgetGuardEvaluation | null {
    if (!preflight) {
        return null;
    }
    const budgetForecast = isPlainRecord(preflight.budget_forecast) ? preflight.budget_forecast : {};
    const defaultWorkflowConfig = buildDefaultWorkflowConfig();
    let rawScopeBudgetGuard: unknown = defaultWorkflowConfig.scope_budget_guard;
    const workflowConfig = readWorkflowConfigRecordForNextStep(repoRoot);
    if (workflowConfig?.scope_budget_guard !== undefined) {
        const validatedWorkflowConfig = validateWorkflowConfig({
            full_suite_validation: defaultWorkflowConfig.full_suite_validation,
            review_execution_policy: defaultWorkflowConfig.review_execution_policy,
            scope_budget_guard: workflowConfig.scope_budget_guard
        });
        rawScopeBudgetGuard = isPlainRecord(validatedWorkflowConfig.scope_budget_guard)
            ? validatedWorkflowConfig.scope_budget_guard
            : defaultWorkflowConfig.scope_budget_guard;
    }

    const changedFilesCount = readScopeBudgetChangedFilesCount(preflight);
    const changedLinesTotal = readScopeBudgetChangedLinesTotal(preflight);
    const totalEstimatedReviewTokens =
        parseOptionalNumberField(budgetForecast.total_estimated_review_tokens)
        ?? 0;
    return evaluateScopeBudgetGuard(
        normalizeScopeBudgetGuardConfig(rawScopeBudgetGuard),
        {
            profileName: profileSummary?.effective_profile || profileSummary?.task_selected_profile || null,
            changedFilesCount,
            changedLinesTotal,
            requiredReviewCount: requiredReviewTypes.length,
            totalEstimatedReviewTokens
        }
    );
}

function buildNextStepProfileSummary(
    repoRoot: string,
    taskEntry: TaskQueueEntry | null,
    taskMode: Record<string, unknown> | null,
    preflight: Record<string, unknown> | null
): NextStepProfileSummary | null {
    const rawTaskProfile = typeof taskMode?.task_profile === 'string' && taskMode.task_profile.trim()
        ? taskMode.task_profile.trim()
        : typeof taskEntry?.profile === 'string' && taskEntry.profile.trim()
            ? taskEntry.profile.trim()
            : null;

    let resolvedSelection: ReturnType<typeof resolveTaskProfileSelection>['selection'] | null;
    try {
        resolvedSelection = resolveTaskProfileSelection(
            resolveBundleRootForTarget(repoRoot),
            rawTaskProfile,
            typeof preflight?.scope_category === 'string' ? preflight.scope_category : null
        ).selection;
    } catch {
        resolvedSelection = null;
    }

    const budgetForecast = preflight?.budget_forecast && typeof preflight.budget_forecast === 'object'
        ? preflight.budget_forecast as Record<string, unknown>
        : null;
    const depthEscalation = preflight?.depth_escalation && typeof preflight.depth_escalation === 'object'
        ? preflight.depth_escalation as Record<string, unknown>
        : null;
    const frozenTaskDecomposition = isPlainRecord(taskMode?.profile_policy_snapshot)
        ? resolveTaskProfileTaskDecompositionPolicy(
            taskMode.profile_policy_snapshot as unknown as TaskProfilePolicySnapshot
        )
        : null;
    let liveTaskDecomposition: ReturnType<typeof resolveTaskProfileSelection>['effective_policy']['task_decomposition'] | null = null;
    if (!frozenTaskDecomposition) {
        try {
            liveTaskDecomposition = resolveTaskProfileSelection(
                resolveBundleRootForTarget(repoRoot),
                rawTaskProfile,
                typeof preflight?.scope_category === 'string' ? preflight.scope_category : null
            ).effective_policy.task_decomposition;
        } catch {
            liveTaskDecomposition = null;
        }
    }
    const legacyProfileName = String(
        taskMode?.active_profile
        || rawTaskProfile
        || resolvedSelection?.effective_profile
        || ''
    ).trim().toLowerCase();
    const taskDecomposition = frozenTaskDecomposition || liveTaskDecomposition || {
        enabled: legacyProfileName === 'strict' || legacyProfileName === 'balanced',
        configured: false,
        provenance: legacyProfileName === 'strict'
            ? 'legacy_snapshot_strict_compatibility'
            : legacyProfileName === 'balanced'
                ? 'legacy_snapshot_balanced_default'
                : 'legacy_snapshot_disabled_default'
    };

    const summary: NextStepProfileSummary = {
        task_selected_profile: rawTaskProfile || resolvedSelection?.task_profile || null,
        profile_selection_source:
            (typeof taskMode?.profile_selection_source === 'string' && taskMode.profile_selection_source.trim())
            || resolvedSelection?.profile_selection_source
            || null,
        effective_profile:
            (typeof taskMode?.active_profile === 'string' && taskMode.active_profile.trim())
            || resolvedSelection?.effective_profile
            || null,
        effective_profile_source:
            (typeof taskMode?.profile_source === 'string' && taskMode.profile_source.trim())
            || resolvedSelection?.effective_profile_source
            || null,
        runtime_active_profile:
            (typeof taskMode?.runtime_active_profile === 'string' && taskMode.runtime_active_profile.trim())
            || resolvedSelection?.runtime_active_profile
            || null,
        runtime_active_profile_source:
            (typeof taskMode?.runtime_profile_source === 'string' && taskMode.runtime_profile_source.trim())
            || resolvedSelection?.runtime_profile_source
            || null,
        task_decomposition_enabled: taskDecomposition?.enabled ?? null,
        task_decomposition_configured: taskDecomposition?.configured ?? null,
        task_decomposition_provenance: taskDecomposition?.provenance ?? null,
        requested_depth:
            parseOptionalNumberField(budgetForecast?.requested_depth)
            ?? parseOptionalNumberField(taskMode?.requested_depth),
        effective_depth:
            parseOptionalNumberField(budgetForecast?.effective_depth)
            ?? parseOptionalNumberField(preflight?.risk_aware_depth && typeof preflight.risk_aware_depth === 'object'
                ? (preflight.risk_aware_depth as Record<string, unknown>).effective_depth
                : null)
            ?? parseOptionalNumberField(taskMode?.effective_depth),
        depth_escalation_reason:
            typeof depthEscalation?.escalation_reason === 'string' && depthEscalation.escalation_reason.trim()
                ? depthEscalation.escalation_reason.trim()
                : null,
        total_forecast_tokens: parseOptionalNumberField(budgetForecast?.total_forecast_tokens),
        effective_forecast_tokens: parseOptionalNumberField(budgetForecast?.effective_forecast_tokens),
        token_economy_active_for_depth:
            typeof budgetForecast?.token_economy_active_for_depth === 'boolean'
                ? budgetForecast.token_economy_active_for_depth
                : null
    };

    if (
        summary.task_selected_profile == null
        && summary.effective_profile == null
        && summary.runtime_active_profile == null
        && summary.task_decomposition_enabled == null
        && summary.requested_depth == null
        && summary.effective_depth == null
        && summary.total_forecast_tokens == null
    ) {
        return null;
    }

    return summary;
}

function resolveProviderFromEnvironment(): ProviderEnvironmentDetectionResult {
    return detectProviderFromEnvironment(process.env);
}

function isGardaSelfGuardDenyAgentEntry(repoRoot: string): boolean {
    return isGardaSelfGuardDenyAgentEntryForBundle(
        isOrchestratorSourceCheckout(repoRoot),
        resolveBundleRootForNextStep(repoRoot)
    );
}

function getPreflightTriggers(preflight: Record<string, unknown> | null): Record<string, unknown> {
    return isPlainRecord(preflight?.triggers) ? preflight.triggers : {};
}

function preflightTouchesProtectedControlPlane(preflight: Record<string, unknown> | null): boolean {
    const triggers = getPreflightTriggers(preflight);
    if (triggers.protected_control_plane_changed === true) {
        return true;
    }
    return Array.isArray(triggers.changed_protected_files) && triggers.changed_protected_files.length > 0;
}

function getPreflightChangedFilesForReviewRemediation(preflight: Record<string, unknown> | null): string[] {
    return Array.isArray(preflight?.changed_files)
        ? preflight.changed_files.map((entry) => normalizePath(entry)).filter(Boolean)
        : [];
}

function getExpandedNonTestReviewRemediationFiles(params: {
    repoRoot: string;
    taskId: string;
    preflight: Record<string, unknown> | null;
    currentChangedFiles?: readonly string[];
    taskMode: Record<string, unknown> | null;
}): string[] {
    if (!params.preflight || !params.currentChangedFiles || params.currentChangedFiles.length === 0) {
        return [];
    }
    const classificationConfig = resolveReviewReuseClassificationConfig(params.preflight, params.repoRoot);
    const scopeBoundary = assessReviewRemediationScopeBoundary(
        getPreflightChangedFilesForReviewRemediation(params.preflight),
        params.currentChangedFiles,
        [
            ...getTaskModeDirtyWorkspaceBaselineChangedFiles(params.repoRoot, params.taskMode),
            ...getTaskManualValidationBoundaryFiles(params.taskId, params.currentChangedFiles)
        ],
        classificationConfig.test_trigger_regexes,
        classificationConfig.file_roles,
        (filePath) => isSafeOrdinaryDocumentationPath(filePath, classificationConfig)
    );
    return scopeBoundary.expandedNonTestFiles;
}

type CurrentGitWorkspaceSnapshot = NonNullable<ReturnType<typeof readCurrentGitWorkspaceSnapshot>>;

function getFilteredNoPreflightClassifyChangedFiles(
    repoRoot: string,
    taskMode?: Record<string, unknown> | null,
    currentSnapshot?: CurrentGitWorkspaceSnapshot | null
): string[] | undefined {
    const workspaceSnapshot = currentSnapshot === undefined
        ? readCurrentGitWorkspaceSnapshot(repoRoot, true)
        : currentSnapshot;
    if (!workspaceSnapshot) {
        return undefined;
    }
    const rawChangedFiles = [...new Set(
        workspaceSnapshot.changed_files.map((entry) => normalizePath(entry)).filter(Boolean)
    )].sort();
    const filteredChangedFiles = filterSourceCheckoutGeneratedRuntimeArtifacts(repoRoot, rawChangedFiles);
    const ignoredGeneratedRuntimeFiles = Array.isArray((workspaceSnapshot as Record<string, unknown>).ignored_generated_runtime_files)
        ? ((workspaceSnapshot as Record<string, unknown>).ignored_generated_runtime_files as unknown[])
            .map((entry) => normalizePath(entry))
            .filter(Boolean)
        : [];
    const taskModeChangedFiles = taskMode?.workflow_config_work === true
        ? filterSourceCheckoutGeneratedRuntimeArtifacts(repoRoot, getTaskModePlannedChangedFiles(taskMode))
        : [];
    const filteredWithTaskModeScope = [...new Set([
        ...filteredChangedFiles,
        ...taskModeChangedFiles
    ])].sort();
    if (ignoredGeneratedRuntimeFiles.length > 0 && filteredChangedFiles.length > 0) {
        return filteredWithTaskModeScope;
    }
    return filteredChangedFiles.length !== rawChangedFiles.length
        ? filteredWithTaskModeScope
        : undefined;
}

function getOrdinaryDocReviewSkips(preflight: Record<string, unknown> | null): { path: string; pattern: string }[] {
    const triggers = getPreflightTriggers(preflight);
    const matches = Array.isArray(triggers.ordinary_doc_path_matches)
        ? triggers.ordinary_doc_path_matches
        : [];
    return matches
        .map((entry) => {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
                return null;
            }
            const raw = entry as Record<string, unknown>;
            const matchedPath = normalizePath(raw.path);
            const pattern = normalizePath(raw.pattern);
            return matchedPath && pattern ? { path: matchedPath, pattern } : null;
        })
        .filter((entry): entry is { path: string; pattern: string } => entry !== null)
        .sort((left, right) => left.path.localeCompare(right.path) || left.pattern.localeCompare(right.pattern));
}

function readStringArrayFromObjects(value: unknown, fieldName: string): string[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value
        .map((entry) => {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
                return null;
            }
            return String((entry as Record<string, unknown>)[fieldName] || '').trim() || null;
        })
        .filter((entry): entry is string => entry !== null)
        .sort();
}

function readOptionalSkillSelectionDetails(value: unknown): NextStepOptionalSkillSelectionSummary['selected_skill_details'] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value
        .map((entry) => {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
                return null;
            }
            const raw = entry as Record<string, unknown>;
            const id = String(raw.id || '').trim();
            const source = String(raw.source || '').trim();
            const allowedSkillPath = String(raw.allowed_skill_path || '').trim();
            if (!id || !source || !allowedSkillPath) {
                return null;
            }
            const pack = String(raw.pack || '').trim() || null;
            return {
                id,
                pack,
                source,
                allowed_skill_path: allowedSkillPath
            };
        })
        .filter((entry): entry is NextStepOptionalSkillSelectionSummary['selected_skill_details'][number] => entry !== null)
        .sort((left, right) => left.id.localeCompare(right.id));
}

function buildOptionalSkillTaskStartInstruction(input: {
    policyMode: string | null;
    selectedSkillIds: string[];
    pendingActivationSkillIds: string[];
    declinedSkillIds: string[];
    recommendedMissingPackIds: string[];
    asIsReason: string | null;
    skillCatalogPath: string | null;
    activationCommands: string[];
    declineCommands: string[];
    selectionPhase: string;
    pathEvidenceSource: string;
    artifactViolations: string[];
}): string {
    if (input.artifactViolations.length > 0) {
        return `Optional skill selection artifact is invalid for current navigator use: ${input.artifactViolations.join(' ')} Rerun classify-change for the current task cycle before activation or review continuation.`;
    }
    if (input.policyMode === 'off') {
        return 'Optional skill selection is disabled by policy; proceed without specialized optional skill activation.';
    }
    if (input.selectionPhase === 'post_diff') {
        if (input.selectedSkillIds.length > 0) {
            return `Selected optional skill(s): ${input.selectedSkillIds.join(', ')} surfaced from post-diff changed paths. Treat this as a post-implementation self-check only; do not activate it as pre-implementation skill use.`;
        }
        if (input.recommendedMissingPackIds.length > 0) {
            return `Optional skill recommendation(s): ${input.recommendedMissingPackIds.join(', ')} surfaced from post-diff changed paths. Treat this as a post-implementation self-check only; do not install or activate them as pre-implementation gate work.`;
        }
        const reason = input.asIsReason || 'generic_context_sufficient';
        return `Optional skill selection surfaced post-diff as_is (${reason}). Treat this as a post-implementation self-check only; no pre-implementation activation is required.`;
    }
    if (input.selectedSkillIds.length > 0) {
        const skillList = input.selectedSkillIds.join(', ');
        if (input.declinedSkillIds.length > 0 && input.pendingActivationSkillIds.length === 0) {
            return `Selected optional skill(s): ${skillList}. Explicit non-use is recorded for ${input.declinedSkillIds.join(', ')}; continue with the normal navigator command.`;
        }
        if (input.pendingActivationSkillIds.length > 0 && input.activationCommands.length > 0) {
            if (isMandatoryOptionalSkillSelectionPolicyMode(input.policyMode)) {
                return `Selected optional skill(s): ${skillList}. Run the activation command(s) before implementation so the timeline records the required chosen role/skill.`;
            }
            const declineHint = input.declineCommands.length > 0
                ? ' If you intentionally will not use it, run the decline command so next-step stops repeating the activation hint.'
                : '';
            return `Selected optional skill(s): ${skillList}. If you use the selected skill, run the activation command(s) before implementation so the timeline records that choice; otherwise continue with the normal navigator command.${declineHint}`;
        }
        if (input.pendingActivationSkillIds.length === 0) {
            return `Selected optional skill(s): ${skillList}. Current-cycle activation evidence is present; continue with the normal navigator command.`;
        }
        return `Selected optional skill(s): ${skillList}. Rerun the navigator until classify-change materializes current-cycle selection evidence, then activate the selected skill before implementation.`;
    }
    if (input.recommendedMissingPackIds.length > 0) {
        if (isMandatoryOptionalSkillSelectionPolicyMode(input.policyMode)) {
            return `Mandatory optional skill selection found missing pack recommendation(s): ${input.recommendedMissingPackIds.join(', ')}. Install a recommended pack, create or choose an installed specialist skill, then rerun classify-change and activation before implementation.`;
        }
        return `No installed optional skill is selected; missing pack recommendation(s): ${input.recommendedMissingPackIds.join(', ')}. Inspect the compact skill catalog before implementation and either install/select a pack through the supported flow or proceed with the recorded no-specialized-skill decision.`;
    }
    const reason = input.asIsReason || 'generic_context_sufficient';
    if (isMandatoryOptionalSkillSelectionPolicyMode(input.policyMode)) {
        return `Mandatory optional skill selection has no installed specialist skill selected (reason: ${reason}). Install or create a relevant specialist skill, choose it for this task, then rerun classify-change and activation before implementation.`;
    }
    const catalogHint = input.skillCatalogPath ? ` Compact catalog: ${input.skillCatalogPath}.` : '';
    return `No specialized optional skill selected; current-cycle evidence records as_is (${reason}). Inspect the compact skill catalog if that looks wrong; otherwise this is the explicit no-specialized-skill-needed decision.${catalogHint}`;
}

function buildOptionalSkillSelectionSummary(
    repoRoot: string,
    cliPrefix: string,
    taskId: string,
    preflight: Record<string, unknown> | null,
    taskText: string | null
): NextStepOptionalSkillSelectionSummary | null {
    const preflightOptional = preflight?.optional_skill_selection;
    if (!preflightOptional || typeof preflightOptional !== 'object' || Array.isArray(preflightOptional)) {
        return null;
    }
    const preflightOptionalRecord = preflightOptional as Record<string, unknown>;
    const bundleRoot = path.join(repoRoot, resolveBundleNameForTarget(repoRoot));
    const artifactPath = normalizePath(String(preflightOptionalRecord.artifact_path || '').trim());
    const resolvedArtifactPath = artifactPath
        ? resolvePathInsideRepo(artifactPath, repoRoot, { allowMissing: true })
        : null;
    const artifact = readOptionalSkillSelectionArtifact(
        bundleRoot,
        taskId
    );
    const artifactPayload = artifact?.payload || null;
    const policyConfigPath = getOptionalSkillSelectionConfigPath(bundleRoot);
    const hasCurrentPolicyConfig = fs.existsSync(policyConfigPath)
        || isOptionalSkillSelectionPolicyConfigured(bundleRoot);
    const currentPolicyMode = hasCurrentPolicyConfig
        ? readOptionalSkillSelectionPolicyConfig(bundleRoot).mode
        : null;
    const artifactViolations = artifact
        ? getOptionalSkillSelectionArtifactViolations(bundleRoot, artifact, {
            requireMaterializedArtifact: false,
            validateAgainstCurrentHeadlines: false,
            validateAgainstCurrentInventory: false,
            expectedTaskTextSha256: computeOptionalSkillTaskTextSha256(String(taskText || '')),
            ...(currentPolicyMode ? { expectedPolicyMode: currentPolicyMode } : {})
        })
        : [];
    const artifactValid = artifactViolations.length === 0;
    const selectedSkillIds = readStringArrayFromObjects(artifactPayload?.selected_installed_skills, 'id');
    const selectedSkillSources = readStringArrayFromObjects(artifactPayload?.selected_installed_skills, 'source');
    const selectedSkillDetails = readOptionalSkillSelectionDetails(artifactPayload?.selected_installed_skills);
    const recommendedMissingPackIds = readStringArrayFromObjects(artifactPayload?.recommended_missing_packs, 'id');
    const rawPolicyMode = String(preflightOptionalRecord.policy_mode || artifactPayload?.policy_mode || '').trim();
    const snapshotPolicyMode = rawPolicyMode ? normalizeOptionalSkillSelectionPolicyMode(rawPolicyMode) : null;
    // Prefer live config when present so policy switches invalidate stale selection routing.
    const policyMode = currentPolicyMode ?? snapshotPolicyMode;
    const decision = String(preflightOptionalRecord.decision || artifactPayload?.decision || '').trim() || null;
    const selectionPhase = normalizeOptionalSkillSelectionPhase(
        artifactPayload?.selection_phase || preflightOptionalRecord.selection_phase,
        'pre_implementation'
    );
    const pathEvidenceSource = normalizeOptionalSkillPathEvidenceSource(
        artifactPayload?.path_evidence_source || preflightOptionalRecord.path_evidence_source,
        selectionPhase === 'post_diff' ? 'actual_changed_files' : 'none'
    );
    const isPostDiffSelection = selectionPhase === 'post_diff';
    const asIsReason = String(artifactPayload?.as_is_reason || '').trim() || null;
    const changedPaths = Array.isArray(artifactPayload?.changed_paths)
        ? artifactPayload.changed_paths
            .map((entry) => String(entry || '').trim())
            .filter(Boolean)
        : [];
    const changedPathsCount = changedPaths.length;
    const visibleSummaryLine = String(preflightOptionalRecord.visible_summary_line || artifactPayload?.visible_summary_line || '').trim() || null;
    const skillCatalogPath = String(artifactPayload?.headlines_path || '').trim() || null;
    const timelineEvidence = artifactPayload
        ? readOptionalSkillSelectionTimelineEvidence(
            bundleRoot,
            taskId
        )
        : null;
    const timelineInvalidJson = timelineEvidence?.invalidJson === true;
    const isMandatoryPolicy = isMandatoryOptionalSkillSelectionPolicyMode(policyMode);
    const activationIndex = artifactPayload && artifactValid && timelineEvidence && !timelineEvidence.invalidJson
        ? isMandatoryPolicy
            ? buildMandatoryCurrentCycleOptionalSkillActivationIndex(artifactPayload, timelineEvidence)
            : buildCurrentCycleOptionalSkillActivationIndex(artifactPayload, timelineEvidence)
        : new Map<string, number>();
    const declineIndex = artifactPayload && artifactValid && timelineEvidence && !timelineEvidence.invalidJson
        ? buildCurrentCycleOptionalSkillDeclineIndex(artifactPayload, timelineEvidence)
        : new Map<string, number>();
    const activatedSkillIds = selectedSkillIds.filter((skillId) => activationIndex.has(skillId));
    const declinedSkillIds = isMandatoryPolicy
        ? []
        : selectedSkillIds.filter((skillId) => declineIndex.has(skillId) && !activationIndex.has(skillId));
    const pendingActivationSkillIds = artifactValid && decision === 'selected_installed_skills' && !isPostDiffSelection
        ? selectedSkillIds.filter((skillId) => !activationIndex.has(skillId) && (isMandatoryPolicy || !declineIndex.has(skillId)))
        : [];
    const activationCommands = pendingActivationSkillIds.map((skillId) => (
        `${cliPrefix} gate activate-optional-skill --task-id ${quoteCommandValue(taskId)} --skill-id ${quoteCommandValue(skillId)} --repo-root "."`
    ));
    const declineCommands = pendingActivationSkillIds
        .filter(() => !isMandatoryOptionalSkillSelectionPolicyMode(policyMode))
        .map((skillId) => (
            `${cliPrefix} gate decline-optional-skill --task-id ${quoteCommandValue(taskId)} --skill-id ${quoteCommandValue(skillId)} --reason "not_used_for_current_implementation" --repo-root "."`
        ));
    return {
        artifact_path: artifactPath || null,
        artifact_present: resolvedArtifactPath ? fs.existsSync(resolvedArtifactPath) : false,
        artifact_violations: artifactViolations,
        timeline_invalid_json: timelineInvalidJson,
        current_policy_mode: currentPolicyMode,
        policy_mode: policyMode,
        decision,
        selection_phase: selectionPhase,
        path_evidence_source: pathEvidenceSource,
        post_diff_self_check: isPostDiffSelection && selectedSkillIds.length > 0,
        selected_skill_ids: selectedSkillIds,
        selected_skill_sources: selectedSkillSources,
        selected_skill_details: selectedSkillDetails,
        activated_skill_ids: activatedSkillIds,
        declined_skill_ids: declinedSkillIds,
        pending_activation_skill_ids: pendingActivationSkillIds,
        recommended_missing_pack_ids: recommendedMissingPackIds,
        as_is_reason: asIsReason,
        changed_paths: changedPaths,
        changed_paths_count: changedPathsCount,
        visible_summary_line: visibleSummaryLine,
        activation_commands: decision === 'selected_installed_skills' && !isPostDiffSelection ? activationCommands : [],
        decline_commands: decision === 'selected_installed_skills' && !isPostDiffSelection ? declineCommands : [],
        skill_catalog_path: skillCatalogPath,
        task_start_instruction: buildOptionalSkillTaskStartInstruction({
            policyMode,
            selectedSkillIds,
            pendingActivationSkillIds,
            declinedSkillIds,
            recommendedMissingPackIds,
            asIsReason,
            skillCatalogPath,
            activationCommands: decision === 'selected_installed_skills' && !isPostDiffSelection ? activationCommands : [],
            declineCommands: decision === 'selected_installed_skills' && !isPostDiffSelection ? declineCommands : [],
            selectionPhase,
            pathEvidenceSource,
            artifactViolations
        })
    };
}

function getPendingOptionalSkillActivationCommand(
    optionalSkillSelection: NextStepOptionalSkillSelectionSummary | null
): { skillId: string; command: string } | null {
    if (!optionalSkillSelection || optionalSkillSelection.decision !== 'selected_installed_skills') {
        return null;
    }
    if (optionalSkillSelection.artifact_violations.length > 0) {
        return null;
    }
    if (optionalSkillSelection.timeline_invalid_json) {
        return null;
    }
    if (!isMandatoryOptionalSkillSelectionPolicyMode(optionalSkillSelection.policy_mode)) {
        return null;
    }
    const pendingSkillId = optionalSkillSelection.pending_activation_skill_ids[0];
    if (!pendingSkillId) {
        return null;
    }
    const command = optionalSkillSelection.activation_commands[0] || null;
    return command ? { skillId: pendingSkillId, command } : null;
}

function getAvailableRelevantOptionalSkillSuggestions(input: {
    repoRoot: string;
    taskText: string;
    changedPaths: string[];
}): string[] {
    try {
        const result = suggestSkills(
            path.join(input.repoRoot, resolveBundleNameForTarget(input.repoRoot)),
            input.repoRoot,
            {
                taskText: input.taskText,
                changedPaths: input.changedPaths,
                limit: 5,
                packLimit: 0
            }
        );
        return result.availableRelevantSkills
            .map((skill) => String(skill.id || '').trim())
            .filter(Boolean)
            .sort();
    } catch {
        return [];
    }
}

function isOptionalSkillPackInstalled(repoRoot: string, packId: string): boolean {
    try {
        const bundleRoot = path.join(repoRoot, resolveBundleNameForTarget(repoRoot));
        return readInstalledSkillPacks(bundleRoot).installedPackIds.includes(packId);
    } catch {
        return false;
    }
}

function getMandatoryOptionalSkillRemediationCommand(
    optionalSkillSelection: NextStepOptionalSkillSelectionSummary | null,
    cliPrefix: string,
    taskText: string,
    options: {
        repoRoot: string;
        reclassifyCommand: string;
    }
): { label: string; command: string; reason: string } | null {
    if (!optionalSkillSelection || !isMandatoryOptionalSkillSelectionPolicyMode(optionalSkillSelection.policy_mode)) {
        return null;
    }
    if (optionalSkillSelection.artifact_violations.length > 0) {
        return null;
    }
    if (optionalSkillSelection.selection_phase === 'post_diff') {
        return null;
    }
    if (optionalSkillSelection.decision === 'selected_installed_skills') {
        return null;
    }
    if (optionalSkillSelection.decision === 'as_is' && optionalSkillSelection.changed_paths_count === 0) {
        return null;
    }

    const recommendedPackId = optionalSkillSelection.recommended_missing_pack_ids[0] || null;
    if (recommendedPackId) {
        // Cheap inventory check avoids suggestSkills discovery I/O on the missing-pack path.
        if (isOptionalSkillPackInstalled(options.repoRoot, recommendedPackId)) {
            return {
                label: 'Rematerialize optional skill selection',
                command: options.reclassifyCommand,
                reason:
                    `Mandatory optional skill selection recommended missing pack ${formatNextStepInlineValue(recommendedPackId)}, ` +
                    `but pack ${formatNextStepInlineValue(recommendedPackId)} is already installed. ` +
                    'Rerun classify-change to materialize selected_installed_skills evidence, then activate the selected skill before implementation. ' +
                    'Do not treat the current as_is/missing-pack decision as activation; choose the installed specialist through rematerialization.'
            };
        }
        return {
            label: `Install optional skill pack ${recommendedPackId}`,
            command: `${cliPrefix} skills add ${quoteCommandValue(recommendedPackId)} --target-root "."`,
            reason:
                `Mandatory optional skill selection recommended missing pack ${formatNextStepInlineValue(recommendedPackId)}, ` +
                'but no installed specialist skill is selected. Install or create an appropriate specialist skill, then rerun classify-change and activate the selected skill before implementation.'
        };
    }

    // For as_is (and other non-missing-pack decisions), probe installed relevant suggestions
    // so the navigator rematerializes instead of looping on skills suggest.
    const relevantInstalledSuggestionIds = getAvailableRelevantOptionalSkillSuggestions({
        repoRoot: options.repoRoot,
        taskText,
        changedPaths: optionalSkillSelection.changed_paths
    });
    if (relevantInstalledSuggestionIds.length > 0) {
        return {
            label: 'Rematerialize optional skill selection',
            command: options.reclassifyCommand,
            reason:
                `Mandatory optional skill selection produced decision ${formatNextStepInlineValue(optionalSkillSelection.decision || 'unknown')}, ` +
                `but installed relevant skill suggestion(s) are already available: ${formatNextStepInlineList(relevantInstalledSuggestionIds)}. ` +
                'Rerun classify-change to materialize selected_installed_skills evidence, then activate the selected skill before implementation. ' +
                'Do not treat the current as_is/missing-pack decision as activation; choose the installed specialist through rematerialization.'
        };
    }

    return {
        label: 'Inspect specialist skill suggestions',
        command: `${cliPrefix} skills suggest --task-text ${quoteCommandValue(taskText)} --target-root "."`,
        reason:
            `Mandatory optional skill selection produced decision ${formatNextStepInlineValue(optionalSkillSelection.decision || 'unknown')} ` +
            'without an installed specialist skill. Install or create an appropriate specialist skill, choose it for this task, then rerun classify-change and activate it before implementation.'
    };
}

function buildResult(params: {
    taskId: string;
    navigatorCommand: string;
    status: NextStepStatus;
    nextGate: string | null;
    title: string;
    reason: string;
    commands: NextStepCommand[];
    missingArtifacts: NextStepArtifactState[];
    presentArtifacts: NextStepArtifactState[];
    fullSuite: NextStepFullSuiteSummary;
    projectMemory?: NextStepProjectMemorySummary | null;
    review: NextStepReviewSummary;
    auditStatus: TaskAuditSummaryResult['status'];
    profile: NextStepProfileSummary | null;
    markdownWorkingPlan?: TaskModeMarkdownWorkingPlanMetadata | null;
    optionalSkillSelection?: NextStepOptionalSkillSelectionSummary | null;
    taskStartGuidance?: NextStepTaskStartGuidanceSummary | null;
    qualityChecklist?: NextStepQualityChecklistSummary | null;
    warnings?: string[];
    reviewCycleBlock?: NextStepReviewCycleBlock | null;
    finalReport?: NextStepFinalReportSummary | null;
    decision?: NextStepRouteDecision | null;
    sourceRuntimeStaleness?: SourceCheckoutRuntimeStalenessResult | null;
}): NextStepResult {
    const intendedGateCommand = params.commands.find((command) => /\bgate\s+[a-z0-9-]+/iu.test(command.command));
    if (
        params.sourceRuntimeStaleness?.isStale
        && params.nextGate !== 'source-runtime-remediation'
        && intendedGateCommand
    ) {
        return buildSourceRuntimeRemediationResult({
            ...params,
            intendedGate: params.nextGate || intendedGateCommand.label,
            intendedCommand: intendedGateCommand.command,
            staleness: params.sourceRuntimeStaleness
        });
    }
    const invalidationImpact = buildInvalidationImpactSummary(params);
    const knownNonBlockingSignals = collectKnownNonBlockingSignals({
        projectMemory: params.projectMemory || null,
        nextGate: params.nextGate,
        reason: params.reason,
        commands: params.commands
    });
    return renderNextStepOutput({
        ...params,
        review: params.status === 'DONE' && params.nextGate === null
            ? {
                ...params.review,
                launchable_review_types: [],
                blocked_review_lanes: [],
                blocked_review_dependencies: [],
                next_review_type: null,
                failed_review_type: null
            }
            : params.review,
        invalidationImpact,
        knownNonBlockingSignals,
        taskQueueStatusContract: buildTaskQueueStatusContract(params.taskId)
    });
}

function buildFinalCloseoutMissingArtifacts(
    repoRoot: string,
    reviewsRoot: string,
    taskId: string,
    paths: {
        finalCloseoutJsonPath: string;
        finalCloseoutMarkdownPath: string;
    }
): NextStepArtifactState[] {
    const finalUserReportPath = path.join(reviewsRoot, `${taskId}-final-user-report.md`);
    return [
        { key: 'final-closeout-json', path: paths.finalCloseoutJsonPath },
        { key: 'final-closeout-markdown', path: paths.finalCloseoutMarkdownPath },
        { key: 'final-user-report', path: finalUserReportPath }
    ].map((artifact) => ({
        key: artifact.key,
        path: toRepoDisplayPath(repoRoot, artifact.path),
        exists: fs.existsSync(artifact.path)
    }));
}

function filterNotRequiredCoreMissingArtifacts(
    missingArtifacts: NextStepArtifactState[],
    options: {
        fullSuiteRequired: boolean;
        compileGateRequired: boolean;
        completionGatePassed: boolean;
    }
): NextStepArtifactState[] {
    return missingArtifacts.filter((artifact) => {
        if (!options.fullSuiteRequired && artifact.key === 'full-suite-validation') {
            return false;
        }
        if (!options.compileGateRequired && artifact.key === 'compile-gate') {
            return false;
        }
        if (options.completionGatePassed && artifact.key === 'completion-gate') {
            return false;
        }
        return true;
    });
}

function buildInvalidationImpactSummary(params: {
    status: NextStepStatus;
    nextGate: string | null;
    title: string;
    reason: string;
    commands: NextStepCommand[];
    review: NextStepReviewSummary;
}): NextStepInvalidationImpactSummary | null {
    if (params.status === 'DONE' || params.status === 'READY' || !params.nextGate) {
        return null;
    }
    const text = `${params.title} ${params.reason}`;
    if (!hasInvalidationSignal(text, params.nextGate)) {
        return null;
    }
    const affectedReviewLanes = getAffectedReviewLanes(text, params.review);
    return {
        stale_artifact_classes: getStaleArtifactClasses(text, params.nextGate),
        affected_review_lanes: affectedReviewLanes,
        minimal_recovery_chain: buildMinimalRecoveryChain(params.nextGate, params.commands, text),
        reuse_candidates: buildReuseCandidates(text, affectedReviewLanes)
    };
}

function hasInvalidationSignal(text: string, nextGate: string): boolean {
    return /\b(?:stale|mismatch|mismatched|does not match|invalidates?|outdated|scope drift|current preflight|latest compile|newer compile|domain-limited remediation|lane-domain current|rebind|review reuse|materialize reuse)\b/iu.test(text)
        || ['classify-change', 'bind-rule-pack-to-preflight'].includes(nextGate);
}

function getStaleArtifactClasses(text: string, nextGate: string): string[] {
    const classes: string[] = [];
    const add = (value: string) => {
        if (!classes.includes(value)) {
            classes.push(value);
        }
    };
    if (/\bpreflight\b|\bscope drift\b|\bchanged fingerprints?\b/iu.test(text) || nextGate === 'classify-change') add('preflight/scope');
    if (/\brule[- ]?pack\b|\bPOST_PREFLIGHT\b/iu.test(text) || nextGate === 'bind-rule-pack-to-preflight') add('rule-pack binding');
    if (/\bcompile\b/iu.test(text) || nextGate === 'compile-gate') add('compile evidence');
    if (/\b(?:full-suite|task test(?: validation)?)\b/iu.test(text) || nextGate === 'full-suite-validation') add('task test evidence');
    if (/\bscoped diff\b/iu.test(text) || nextGate === 'build-scoped-diff') add('scoped diff metadata');
    if (/\breview[- ]?context\b/iu.test(text) || nextGate === 'build-review-context') add('review context');
    if (/\brouting\b|\bREVIEWER_DELEGATION_ROUTED\b/iu.test(text) || nextGate === 'record-review-routing') add('reviewer routing');
    if (/\blaunch\b|\binvocation\b/iu.test(text) || ['prepare-reviewer-launch', 'complete-reviewer-launch', 'record-review-invocation'].includes(nextGate)) add('reviewer launch/invocation');
    if (/\breceipt\b|\breview artifact\b|\breview output\b|\breviewer_provenance\b/iu.test(text) || nextGate === 'record-review-result') add('review artifact/receipt');
    if (/\brequired-reviews-check\b|\breview gate\b/iu.test(text) || nextGate === 'required-reviews-check') add('review gate evidence');
    return classes.length > 0 ? classes : [nextGate];
}

function getAffectedReviewLanes(text: string, review: NextStepReviewSummary): string[] {
    const lanes = new Set<string>();
    for (const reviewType of review.required_reviews) {
        const quoted = new RegExp(`['"]${reviewType}['"]`, 'iu');
        const labelled = new RegExp(`\\b${reviewType}\\b(?=\\s+(?:review|lane|context|routing|receipt|PASS|evidence))`, 'iu');
        if (quoted.test(text) || labelled.test(text)) {
            lanes.add(reviewType);
        }
    }
    if (review.next_review_type) {
        lanes.add(review.next_review_type);
    }
    for (const lane of review.blocked_review_lanes) {
        lanes.add(lane.review_type);
        for (const blocker of lane.blocked_by) {
            if (review.required_reviews.includes(blocker)) {
                lanes.add(blocker);
            }
        }
    }
    return review.required_reviews.filter((reviewType) => lanes.has(reviewType));
}

function buildMinimalRecoveryChain(nextGate: string, commands: NextStepCommand[], text: string): string[] {
    const chain = [nextGate];
    if (nextGate === 'classify-change') {
        chain.push('rerun navigator for POST_PREFLIGHT, compile, and review refresh decisions');
    } else if (nextGate === 'build-review-context' && /\breview reuse\b|\bmaterialize reuse\b|\brebind\b|\blane-domain current\b/iu.test(text)) {
        chain.push('materialize current-cycle review reuse');
        chain.push('rerun navigator before downstream review/check gates');
    } else if (nextGate.startsWith('record-review') || nextGate.includes('reviewer')) {
        chain.push('record current reviewer evidence');
        chain.push('rerun navigator before review gate');
    } else if (commands.length > 0) {
        chain.push('rerun navigator after the printed command');
    }
    return chain;
}

function buildReuseCandidates(text: string, affectedReviewLanes: string[]): string[] {
    if (/\breuse eligibility validation\b.*\bbefore treating\b|\bbefore treating .*PASS evidence as reusable\b/iu.test(text)) {
        return affectedReviewLanes.length > 0
            ? affectedReviewLanes.map((reviewType) => (
                `${reviewType} (historical PASS evidence exists; authoritative reuse eligibility is pending build-review-context validation)`
            ))
            : ['historical PASS evidence exists; authoritative reuse eligibility is pending build-review-context validation'];
    }
    if (!/\breview reuse\b|\bmaterialize reuse\b|\blane-domain current\b|\bdomain-limited remediation\b|\bexisting .*PASS evidence\b/iu.test(text)) {
        return ['none indicated'];
    }
    if (affectedReviewLanes.length === 0) {
        return ['unchanged upstream PASS evidence, if named by the current gate reason'];
    }
    return affectedReviewLanes.map((reviewType) => `${reviewType} (current PASS evidence may be rebound; do not launch a fresh reviewer unless the navigator asks)`);
}

export function buildReviewReuseCandidatesForDiagnostics(text: string, affectedReviewLanes: string[]): string[] {
    return buildReuseCandidates(text, affectedReviewLanes);
}

export function buildFocusedRecoveryCoverageContractSha256(options: {
    reviewType: string;
    preflight: Record<string, unknown>;
    repoRoot: string;
    preflightPath?: string;
}): string {
    return buildDeclaredReviewCoverageContract(options).contract.contract_sha256;
}

function getCurrentWorkspaceRefreshChangedFiles(
    repoRoot: string,
    preflight: Record<string, unknown> | null,
    fallbackChangedFiles: string[] | undefined,
    workspaceSnapshotRequest?: WorkspaceSnapshotRequest
): string[] | undefined {
    const detectionSource = String(preflight?.detection_source || '').trim().toLowerCase();
    if (detectionSource !== 'explicit_changed_files') {
        return fallbackChangedFiles;
    }
    const includeUntracked = typeof preflight?.include_untracked === 'boolean'
        ? preflight.include_untracked
        : true;
    const currentSnapshot = readCurrentGitWorkspaceSnapshot(
        repoRoot,
        includeUntracked,
        workspaceSnapshotRequest
    );
    if (!currentSnapshot) {
        return fallbackChangedFiles;
    }
    const snapshotChangedFiles = [...new Set(
        currentSnapshot.changed_files.map((entry: string) => normalizePath(entry)).filter(Boolean)
    )].sort();
    return mergeTaskOwnedMetadataRefreshFiles(snapshotChangedFiles, fallbackChangedFiles);
}

function getPreflightRefreshCommandChangedFiles(params: {
    repoRoot: string;
    taskMode: Record<string, unknown> | null;
    preflight: Record<string, unknown> | null;
    fallbackChangedFiles: string[] | undefined;
    includeFullFailedReviewRemediationScope?: boolean;
    workspaceSnapshotRequest?: WorkspaceSnapshotRequest;
}): string[] | undefined {
    const plannedChangedFiles = filterSourceCheckoutGeneratedRuntimeArtifacts(
        params.repoRoot,
        getTaskModePlannedChangedFiles(params.taskMode)
    );
    if (plannedChangedFiles.length > 0) {
        const taskScopedChangedFiles = params.taskMode?.workflow_config_work === true
            ? filterSourceCheckoutGeneratedRuntimeArtifacts(params.repoRoot, getPreflightRefreshChangedFiles(params.repoRoot, params.taskMode, params.preflight))
            : plannedChangedFiles;
        const currentChangedFiles = filterOptionalSourceCheckoutGeneratedRuntimeArtifacts(params.repoRoot, getCurrentWorkspaceRefreshChangedFiles(
            params.repoRoot,
            params.preflight,
            params.fallbackChangedFiles,
            params.workspaceSnapshotRequest
        ));
        if (!currentChangedFiles) {
            return taskScopedChangedFiles;
        }
        if (params.taskMode?.workflow_config_work === true) {
            return currentChangedFiles.length > 0
                ? [...new Set([...taskScopedChangedFiles, ...currentChangedFiles])].sort()
                : taskScopedChangedFiles;
        }
        const plannedSet = new Set(plannedChangedFiles);
        const dirtyBaselineSet = new Set([
            ...getTaskModeDirtyWorkspaceBaselineChangedFiles(params.repoRoot, params.taskMode),
            ...getPreflightTriggerChangedFiles(params.repoRoot, params.preflight, 'dirty_workspace_baseline_changed_files')
        ]);
        // Task-mode hashes exist only for orchestrator work; an ordinary task proves an unchanged
        // baseline through the preflight's protected hashes, exactly as the explicit-scope branch below.
        const dirtyBaselineFileHashes = {
            ...getTaskModeDirtyWorkspaceBaselineFileHashes(params.repoRoot, params.taskMode),
            ...getPreflightTriggerFileHashes(params.repoRoot, params.preflight, 'dirty_workspace_protected_file_hashes')
        };
        const unchangedDirtyBaselineSet = new Set(
            [...dirtyBaselineSet].filter((changedFile) => (
                dirtyBaselineFileMatchesCurrent(params.repoRoot, changedFile, dirtyBaselineFileHashes)
            ))
        );
        const currentTaskScopeChangedFiles = currentChangedFiles.filter((changedFile) => (
            plannedSet.has(changedFile)
                || !unchangedDirtyBaselineSet.has(changedFile)
        ));
        const currentChangedSet = new Set(currentChangedFiles);
        const taskScopedRefreshChangedFiles = taskScopedChangedFiles.filter((changedFile) => (
            !dirtyBaselineSet.has(changedFile) || currentChangedSet.has(changedFile)
        ));
        return currentTaskScopeChangedFiles.length > 0
            ? [...new Set([...taskScopedRefreshChangedFiles, ...currentTaskScopeChangedFiles])].sort()
            : taskScopedChangedFiles;
    }
    const explicitAuthorizedFiles = String(params.preflight?.detection_source || '').trim().toLowerCase()
        === 'explicit_changed_files'
        && Array.isArray(params.preflight?.authorized_files)
        ? normalizeWorkspaceRelativePaths(params.repoRoot, params.preflight.authorized_files)
        : [];
    if (explicitAuthorizedFiles.length > 0 && !params.includeFullFailedReviewRemediationScope) {
        const currentChangedFiles = filterOptionalSourceCheckoutGeneratedRuntimeArtifacts(
            params.repoRoot,
            getCurrentWorkspaceRefreshChangedFiles(
                params.repoRoot,
                params.preflight,
                params.fallbackChangedFiles,
                params.workspaceSnapshotRequest
            )
        );
        if (!currentChangedFiles) {
            return explicitAuthorizedFiles;
        }
        const authorizedSet = new Set(explicitAuthorizedFiles);
        const dirtyBaselineSet = new Set([
            ...getTaskModeDirtyWorkspaceBaselineChangedFiles(params.repoRoot, params.taskMode),
            ...getPreflightTriggerChangedFiles(
                params.repoRoot,
                params.preflight,
                'dirty_workspace_baseline_changed_files'
            )
        ]);
        const dirtyBaselineFileHashes = {
            ...getTaskModeDirtyWorkspaceBaselineFileHashes(params.repoRoot, params.taskMode),
            ...getPreflightTriggerFileHashes(
                params.repoRoot,
                params.preflight,
                'dirty_workspace_protected_file_hashes'
            )
        };
        const unchangedDirtyBaselineSet = new Set(
            [...dirtyBaselineSet].filter((changedFile) => (
                dirtyBaselineFileMatchesCurrent(params.repoRoot, changedFile, dirtyBaselineFileHashes)
            ))
        );
        const taskScopedCurrentFiles = currentChangedFiles.filter((changedFile) => (
            authorizedSet.has(changedFile) || !unchangedDirtyBaselineSet.has(changedFile)
        ));
        return taskScopedCurrentFiles.length > 0
            ? taskScopedCurrentFiles
            : explicitAuthorizedFiles;
    }
    const dirtyBaselineCommandFiles = getTaskModeDirtyWorkspaceBaselineCommandChangedFiles(params.repoRoot, params.taskMode);
    if (dirtyBaselineCommandFiles.length > 0) {
        return filterOptionalSourceCheckoutGeneratedRuntimeArtifacts(params.repoRoot, dirtyBaselineCommandFiles);
    }
    return filterOptionalSourceCheckoutGeneratedRuntimeArtifacts(params.repoRoot, getCurrentWorkspaceRefreshChangedFiles(
        params.repoRoot,
        params.preflight,
        params.fallbackChangedFiles,
        params.workspaceSnapshotRequest
    ));
}

function filterOptionalSourceCheckoutGeneratedRuntimeArtifacts(repoRoot: string, changedFiles: string[] | undefined): string[] | undefined {
    return changedFiles ? filterSourceCheckoutGeneratedRuntimeArtifacts(repoRoot, changedFiles) : undefined;
}

function filterSourceCheckoutGeneratedRuntimeArtifacts(repoRoot: string, changedFiles: readonly string[]): string[] {
    const isSourceCheckout = isOrchestratorSourceCheckout(repoRoot);
    return [...new Set(
        changedFiles
            .map((entry) => normalizePath(entry))
            .filter((entry) => entry && !isSourceCheckoutGeneratedRuntimeArtifactPath(entry, isSourceCheckout))
    )].sort();
}

function buildAuthenticatedScopeClassifyChangeCommand(params: {
    repoRoot: string;
    cliPrefix: string;
    taskId: string;
    taskMode: Record<string, unknown> | null;
    taskModePath: string | null;
    preflightCommandPath: string;
    rulePackCommandPath: string | null;
    includePlannedScope: boolean;
    changedFiles?: string[];
    taskIntent?: string | null;
    taskQueueEntries: ReadonlyMap<string, TaskQueueEntry>;
}): string {
    const authenticatedTaskIntent = params.taskIntent
        || params.taskQueueEntries.get(params.taskId)?.title;
    const classifyParams = {
        ...params,
        taskIntent: authenticatedTaskIntent
    };
    const splitCheckpointScope = resolveAuthenticatedSplitCheckpointCommandScope(
        params.repoRoot,
        params.taskId,
        params.taskQueueEntries
    );
    const callerChangedFiles = normalizeChangedFileSet(params.changedFiles || []);
    if (
        splitCheckpointScope
        && !splitCheckpointScope.violation
        && splitCheckpointScope.changedFiles.length > 0
        && splitCheckpointScope.detectionSource
    ) {
        if (
            callerChangedFiles.length > 0
            && !sameChangedFileSet(callerChangedFiles, splitCheckpointScope.changedFiles)
        ) {
            return buildClassifyChangeCommand(classifyParams);
        }
        return buildClassifyChangeCommand({
            ...classifyParams,
            includePlannedScope: false,
            changedFiles: splitCheckpointScope.changedFiles,
            detectionSource: splitCheckpointScope.detectionSource
        });
    }
    return buildClassifyChangeCommand(classifyParams);
}

function normalizeChangedFileSet(changedFiles: readonly string[]): string[] {
    return [...new Set(changedFiles.map((entry) => normalizePath(entry)).filter(Boolean))].sort();
}

function sameChangedFileSet(left: readonly string[], right: readonly string[]): boolean {
    const normalizedLeft = normalizeChangedFileSet(left);
    const normalizedRight = normalizeChangedFileSet(right);
    return normalizedLeft.length === normalizedRight.length
        && normalizedLeft.every((entry, index) => entry === normalizedRight[index]);
}

function dirtyBaselineFileMatchesCurrent(
    repoRoot: string,
    changedFile: string,
    dirtyBaselineFileHashes: Record<string, string>
): boolean {
    const normalizedChangedFile = normalizeWorkspaceRelativePath(repoRoot, changedFile);
    if (!normalizedChangedFile) {
        return false;
    }
    const expectedHash = dirtyBaselineFileHashes[normalizedChangedFile];
    if (!expectedHash) {
        return false;
    }
    const currentHash = fileSha256(path.resolve(repoRoot, normalizedChangedFile));
    return !!currentHash && currentHash.trim().toLowerCase() === expectedHash;
}

function getPreflightTriggerChangedFiles(
    repoRoot: string,
    preflight: Record<string, unknown> | null,
    fieldName: string
): string[] {
    const triggers = preflight?.triggers;
    if (!triggers || typeof triggers !== 'object' || Array.isArray(triggers)) {
        return [];
    }
    const value = (triggers as Record<string, unknown>)[fieldName];
    return normalizeWorkspaceRelativePaths(repoRoot, value);
}

function getPreflightTriggerFileHashes(
    repoRoot: string,
    preflight: Record<string, unknown> | null,
    fieldName: string
): Record<string, string> {
    const triggers = preflight?.triggers;
    if (!triggers || typeof triggers !== 'object' || Array.isArray(triggers)) {
        return {};
    }
    const value = (triggers as Record<string, unknown>)[fieldName];
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {};
    }
    const hashes: Record<string, string> = {};
    for (const [filePath, hash] of Object.entries(value as Record<string, unknown>)) {
        countNextStepWork('visit:next-step:event:2506');
        const normalizedPath = normalizeWorkspaceRelativePath(repoRoot, filePath);
        const normalizedHash = String(hash || '').trim().toLowerCase();
        if (normalizedPath && /^[0-9a-f]{64}$/u.test(normalizedHash)) {
            hashes[normalizedPath] = normalizedHash;
        }
    }
    return hashes;
}

function getBuildReviewContextReuseCandidateHint(
    eventsRoot: string,
    taskId: string,
    state: ReviewArtifactState
): ReviewReuseCandidateHint {
    return state.reusedExistingReview && timelineHasReviewReuseRecordedAfterCompile(eventsRoot, taskId, state)
        ? 'current-context-candidate'
        : 'validation-required';
}

function buildSourceRuntimeRemediationResult(params: {
    taskId: string;
    navigatorCommand: string;
    intendedGate: string;
    intendedCommand: string;
    staleness: SourceCheckoutRuntimeStalenessResult;
    missingArtifacts: NextStepArtifactState[];
    presentArtifacts: NextStepArtifactState[];
    fullSuite: NextStepFullSuiteSummary;
    projectMemory?: NextStepProjectMemorySummary | null;
    review: NextStepReviewSummary;
    auditStatus: TaskAuditSummaryResult['status'];
    profile: NextStepProfileSummary | null;
    markdownWorkingPlan?: TaskModeMarkdownWorkingPlanMetadata | null;
}): NextStepResult {
    const violationSummary = params.staleness.violations.length > 0
        ? params.staleness.violations.join('; ')
        : 'source checkout generated runtime may be stale';
    const remediation = params.staleness.remediation
        || `Run "${buildForcedSourceCheckoutRuntimeBuildCommand()}" before continuing gate execution from this source checkout. ` +
            'This disables build-script and publish-runtime reuse so stale generated runtime evidence is refreshed.';
    return buildResult({
        taskId: params.taskId,
        navigatorCommand: params.navigatorCommand,
        status: 'BLOCKED',
        nextGate: 'source-runtime-remediation',
        title: 'Rebuild source-checkout runtime before continuing.',
        reason:
            `Source checkout generated runtime is stale: ${violationSummary}. ` +
            `Remediation blocks intended gate '${params.intendedGate}'. ` +
            'Use the forced rebuild command below so build-script and publish-runtime reuse cannot leave stale runtime evidence in place. ' +
            `After the rebuild, rerun the navigator to continue with '${params.intendedGate}': ${params.intendedCommand}.`,
        commands: [
            buildCommand('Rebuild source-checkout runtime', remediation.replace(/^Run\s+"([^"]+)".*$/u, '$1'))
        ],
        missingArtifacts: params.missingArtifacts,
        presentArtifacts: params.presentArtifacts,
        fullSuite: params.fullSuite,
        projectMemory: params.projectMemory || null,
        review: params.review,
        auditStatus: params.auditStatus,
        profile: params.profile,
        markdownWorkingPlan: params.markdownWorkingPlan || null
    });
}

function buildTaskEntryRulePackCommand(
    repoRoot: string,
    cliPrefix: string,
    taskId: string,
    taskMode: Record<string, unknown> | null,
    taskModePath: string | null,
    rulePackCommandPath: string | null
): string {
    const effectiveDepth = typeof taskMode?.effective_depth === 'number'
        ? taskMode.effective_depth
        : null;
    const ruleFileNames = selectTaskEntryRulePackFileNames({ effectiveDepth });
    return [
        `${cliPrefix} gate load-rule-pack`,
        `--task-id "${taskId}"`,
        '--stage "TASK_ENTRY"',
        ...buildGatePathCommandParts({ artifact_path: rulePackCommandPath }),
        ...buildTaskModePathCommandParts(repoRoot, taskId, taskModePath),
        ...ruleFileNames.map((fileName) => (
            `--loaded-rule-file "${buildBundleRelativePath(repoRoot, `live/docs/agent-rules/${fileName}`)}"`
        )),
        '--repo-root "."'
    ].join(' ');
}

function resolveRulePackStage(rulePack: Record<string, unknown> | null): string | null {
    const latestStage = typeof rulePack?.latest_stage === 'string'
        ? rulePack.latest_stage.trim()
        : '';
    if (latestStage) {
        return latestStage;
    }
    return typeof rulePack?.stage === 'string' ? rulePack.stage.trim() || null : null;
}

/**
 * A current POST_PREFLIGHT refusal, or a task-required lane blocked by the frozen policy before classification.
 * Both use the same operator-approved adoption; a reverted policy change clears the proposal.
 */
function readProfilePolicyAdoptionRoute(
    repoRoot: string,
    taskMode: Record<string, unknown> | null,
    rulePack: Record<string, unknown> | null,
    events: readonly { event_type: string; sequence: number; details?: Record<string, unknown> | null }[],
    buildAdoptionCommand: (policyDigest: string) => string,
    requiredLaneConflict: string | null = null
): NonNullable<NextStepStartupRouteOptions['profilePolicyAdoption']> | null {
    const reason = requiredLaneConflict || readProfilePolicyRefusal(rulePack, events);
    const frozen = taskMode?.profile_policy_snapshot;
    if (!reason || !isPlainRecord(frozen)) return null;
    try {
        const adoption = readReviewPolicyAdoption(
            path.join(repoRoot, resolveBundleNameForTarget(repoRoot)), frozen as unknown as TaskProfilePolicySnapshot
        );
        return adoption.drift
            ? { reason, laneChanges: adoption.laneChanges, unadoptableChanges: adoption.unadoptableChanges,
                command: buildAdoptionCommand(adoption.digest ?? '') }
            : null;
    } catch {
        // Unreadable policy inputs leave the ordinary rule-pack route, whose gate reports them.
        return null;
    }
}

function readProfilePolicyRefusal(
    rulePack: Record<string, unknown> | null,
    events: readonly { event_type: string; sequence: number; details?: Record<string, unknown> | null }[]
): string | null {
    if (resolveRulePackStage(rulePack) !== 'POST_PREFLIGHT' || rulePack?.status === 'PASSED') return null;
    const stages = rulePack?.stages;
    const postPreflight = stages && typeof stages === 'object' ? (stages as Record<string, unknown>).post_preflight : null;
    const violations = postPreflight && typeof postPreflight === 'object'
        ? (postPreflight as Record<string, unknown>).violations : null;
    const reason = Array.isArray(violations)
        ? violations.find((entry): entry is string => typeof entry === 'string'
            && entry.includes('Task profile policy inputs changed after preflight'))
        : undefined;
    if (!reason) return null;
    let refusedAt = -1, enteredAt = -1;
    for (const event of events) {
        if (event.event_type === 'RULE_PACK_LOAD_FAILED'
            && String(event.details?.stage || '').trim().toUpperCase() === 'POST_PREFLIGHT') refusedAt = Math.max(refusedAt, event.sequence);
        else if (event.event_type === 'TASK_MODE_ENTERED') enteredAt = Math.max(enteredAt, event.sequence);
    }
    return refusedAt > enteredAt ? reason : null;
}

export function createNextStepDecisionRouteCoordinator(
    binding: AuthenticatedNextStepDecisionBinding
): (
    checkpoint: NextStepDecisionCheckpoint,
    kind: NextStepDecisionKind,
    route: NextStepDecisionRoutePayload | null
) => NextStepDecisionRoutePayload | null {
    const decisionCandidates = new Map<
        NextStepDecisionCheckpoint,
        NextStepDecisionCandidate<NextStepDecisionRoutePayload>
    >();
    let nextDecisionCheckpointIndex = 0;

    return (checkpoint, kind, route) => {
        const expectedCheckpoint = NEXT_STEP_DECISION_CHECKPOINT_PRECEDENCE[nextDecisionCheckpointIndex];
        if (checkpoint !== expectedCheckpoint) {
            throw new Error(
                `Next-step decision checkpoint ${checkpoint} was evaluated out of order; expected ${expectedCheckpoint}.`
            );
        }
        decisionCandidates.set(checkpoint, { checkpoint, kind, evaluation: 'evaluated', route });
        nextDecisionCheckpointIndex += 1;
        const decision = selectNextStepDecision(createAuthenticatedNextStepStateProjection({
            binding,
            candidates: NEXT_STEP_DECISION_CHECKPOINT_PRECEDENCE.map((candidateCheckpoint) => (
                decisionCandidates.get(candidateCheckpoint) ?? {
                    checkpoint: candidateCheckpoint,
                    kind: 'normal',
                    evaluation: 'pending',
                    route: null
                }
            ))
        }));
        return decision?.route ?? null;
    };
}

export function resolveNextStepGuardDecisionWithWorkflowConfigBoundary<TEvaluation>(options: {
    readEvaluation: () => TEvaluation;
    resolveDecisionRoute: (evaluation: TEvaluation) => NextStepGuardDecision;
    buildWorkflowConfigValidationRoute: (error: unknown) => NextStepDecisionRoutePayload;
}): {
    kind: NextStepDecisionKind;
    route: NextStepDecisionRoutePayload | null;
    warnings: string[];
} {
    let evaluation: TEvaluation;
    try {
        evaluation = options.readEvaluation();
    } catch (error: unknown) {
        return {
            kind: 'normal',
            route: options.buildWorkflowConfigValidationRoute(error),
            warnings: []
        };
    }

    const resolution = options.resolveDecisionRoute(evaluation);
    return {
        kind: 'split',
        route: resolution.route,
        warnings: resolution.warnings
    };
}

function buildPendingNextStepEffectRoute(options: {
    effects: NextStepEffectController;
    repoRoot: string;
    eventsRoot: string;
    reviewsRoot: string;
    taskId: string;
    cliPrefix: string;
    customPreflightFlag: string;
}): NextStepDecisionRoutePayload | null {
    const plan = options.effects.pendingPlan();
    if (!plan) {
        return null;
    }
    const summaries = plan.effects.map((effect) => effect.summary);
    const command = [
        `${options.cliPrefix} gate next-step`,
        `--task-id ${quoteCommandValue(options.taskId)}${options.customPreflightFlag}`,
        '--execute-effects',
        `--effect-plan-sha256 ${quoteCommandValue(plan.plan_sha256)}`,
        `--events-root ${quoteCommandValue(toRepoDisplayPath(options.repoRoot, options.eventsRoot))}`,
        `--reviews-root ${quoteCommandValue(toRepoDisplayPath(options.repoRoot, options.reviewsRoot))}`,
        '--repo-root "."'
    ].join(' ');
    return {
        status: 'BLOCKED',
        nextGate: 'next-step-effect',
        title: 'Execute the guarded next-step effect plan.',
        reason:
            'Next-step inspection is side-effect free. The authenticated state requires explicit effect execution before routing can continue. ' +
            `Plan ${plan.plan_sha256} contains ${plan.effects.length} ordered effect(s): ${summaries.join('; ')}.`,
        commands: [buildCommand('Execute next-step effects', command)]
    };
}

export function resolveNextStepDecisionRoute(
    context: NextStepResolutionContext,
    effects: NextStepEffectController = createNextStepEffectPlanner(),
    onCloseoutCandidate?: () => void,
    workspaceRequest?: WorkspaceSnapshotRequest
): NextStepResult {
    return measureNextStepPhase('decision', () => {
    const {
        repoRoot,
        taskId,
        reviewsRoot,
        eventsRoot,
        cliPrefix,
        taskModePath,
        preflightCommandPath,
        readinessArtifacts,
        preflightPath,
        rulePackPath,
        rulePackCommandPath,
        preflight,
        rulePack,
        taskMode,
        preflightSha256,
        taskEventsPath,
        inspectionRetry
    } = context;
    const customPreflightFlag = path.relative(path.join(reviewsRoot, `${taskId}-preflight.json`), preflightPath)
        ? ` --preflight-path ${quoteCommandValue(preflightCommandPath)}` : '';
    const navigatorCommand = buildNavigatorCommand(cliPrefix, taskId) + customPreflightFlag
        + (path.relative(resolveReviewsRoot(repoRoot), reviewsRoot)
            ? ` --reviews-root ${quoteCommandValue(toRepoDisplayPath(repoRoot, reviewsRoot))}` : '')
        + (path.relative(resolveEventsRoot(repoRoot), eventsRoot)
            ? ` --events-root ${quoteCommandValue(toRepoDisplayPath(repoRoot, eventsRoot))}` : '');
    const markdownWorkingPlan = readOptionalMarkdownWorkingPlan(repoRoot, taskId);
    const taskEntries = readTaskQueueEntries(repoRoot);
    const taskEntry = taskEntries.get(taskId) || null;
    // Every restart command names the current preflight's intent, so a restart keeps the
    // task-criteria binding of the passed reviews (resolveRestartTaskIntent).
    const restartTaskIntent = resolveRestartTaskIntent({
        repoRoot, taskId, preflight: preflight as unknown as Record<string, unknown> | null, taskMode
    }) || taskId;
    const taskIdCaseMismatch = taskEntry ? null : resolveTaskQueueCaseMismatch(taskEntries, taskId);
    let taskRequiredReviewDeclarationError: string | null = null;
    let taskRequiredReviewUnavailable = false;
    let taskRequiredReviewSelectionStale = false;
    let taskRequiredReviewFrozenConflict: string | null = null;
    if (taskEntry) {
        try {
            const declaration = resolveTaskRequiredReviewDeclaration({
                taskId,
                notes: taskEntry.notes,
                reviewCapabilities: getReviewCapabilities(repoRoot),
                confirmedReviewFollowUpTask: isConfirmedReviewFollowUpTaskSnapshot(taskMode?.profile_policy_snapshot)
            });
            const frozen = taskMode?.profile_policy_snapshot;
            const laneSelection = isPlainRecord(frozen) ? frozen.review_lane_selection : null;
            const capabilities = isPlainRecord(laneSelection) ? laneSelection.review_capabilities : null;
            const blocked = isPlainRecord(capabilities)
                ? declaration?.applied_reviews.filter(lane => capabilities[lane] !== true) ?? [] : [];
            if (blocked.length) taskRequiredReviewFrozenConflict = `Task-required review lanes ${blocked.join(', ')} are enabled `
                + 'in the live capabilities but unavailable in the review policy frozen at task-mode entry.';
            if (preflight) assertTaskRequiredReviewSelection(taskId, taskEntry.notes, preflight.required_reviews || {}, preflight);
        } catch (error: unknown) {
            taskRequiredReviewDeclarationError = error instanceof Error ? error.message : String(error);
            taskRequiredReviewUnavailable = error instanceof TaskRequiredReviewUnavailableError;
            taskRequiredReviewSelectionStale = error instanceof TaskRequiredReviewSelectionError;
        }
    }
    const executionProviderDetection = resolveProviderFromEnvironment();
    const defaultExecutionProvider = executionProviderDetection.provider;
    const profileSummary = buildNextStepProfileSummary(repoRoot, taskEntry, taskMode, preflight);
    const findingPolicyResolution = resolveLockedReviewFindingPolicyFromPreflight(
        preflight || {
            profile_policy_snapshot: isPlainRecord(taskMode?.profile_policy_snapshot)
                ? taskMode.profile_policy_snapshot
                : null
        }
    );
    const findingPolicySummary = {
        review_finding_policy_id: findingPolicyResolution.policy.policy_id,
        review_finding_policy_source: findingPolicyResolution.source,
        review_finding_policy_actions: {
            ...findingPolicyResolution.policy.findings,
            residual_risk: findingPolicyResolution.policy.residual_risk
        }
    };
    const optionalSkillSelectionSummary = buildOptionalSkillSelectionSummary(
        repoRoot,
        cliPrefix,
        taskId,
        preflight,
        taskEntry?.title || null
    );
    let workflowReviewPolicy: ResolvedReviewExecutionPolicyConfig = {
        mode: LEGACY_REVIEW_EXECUTION_POLICY_MODE,
        configured: false
    };
    let workflowConfigRecord: Record<string, unknown> | null = null;
    const buildUnavailableReadinessResult = (route: NextStepDecisionRoutePayload, unavailable: string): NextStepResult => {
        const coreArtifacts = artifactState(repoRoot, buildNextStepCoreArtifactSpecs(readinessArtifacts));
        return buildResult({
            taskId,
            navigatorCommand,
            ...route,
            commands: route.commands ?? [],
            missingArtifacts: coreArtifacts.missing,
            presentArtifacts: coreArtifacts.present,
            fullSuite: {
                enabled: null,
                command: null,
                placement: null,
                config_path: null,
                config_source: 'unavailable_workflow_config',
                note: `Task test validation is unavailable until ${unavailable}.`
            },
            review: {
                required_reviews: [],
                review_execution_policy_mode: LEGACY_REVIEW_EXECUTION_POLICY_MODE,
                review_execution_policy_source: 'workflow_config_fallback',
                ...findingPolicySummary,
                launchable_review_types: [],
                blocked_review_lanes: [],
                failed_review_type: null,
                next_review_type: null,
                blocked_review_dependencies: [],
                ordinary_doc_review_skips: [],
                trust: null,
                trust_note: `Review trust is unavailable until ${unavailable}.`
            },
            auditStatus: 'INCOMPLETE',
            profile: profileSummary,
            markdownWorkingPlan,
            optionalSkillSelection: optionalSkillSelectionSummary,
            sourceRuntimeStaleness: detectSourceCheckoutRuntimeStaleness(repoRoot)
        });
    };
    const resolveWorkspaceAuthorityRejection = (error: unknown): NextStepDecisionRoutePayload => {
        if (!(error instanceof ProjectValidationAuthorityError)) throw error;
        return resolveValidationAuthorityOperatorRoute(error.message, error.issue, cliPrefix);
    };
    try {
        workflowConfigRecord = readWorkflowConfigRecordForNextStep(repoRoot);
        workflowReviewPolicy = resolveReviewExecutionPolicyForNextStep(workflowConfigRecord);
    } catch (error: unknown) {
        return buildUnavailableReadinessResult({
            status: 'BLOCKED', nextGate: 'workflow-config-validation',
            title: 'Validate workflow configuration before continuing.',
            reason: error instanceof Error ? error.message : String(error),
            commands: [buildCommand('Validate workflow config', `${cliPrefix} workflow validate --target-root "."`)]
        }, 'workflow config validation passes');
    }
    // Cleanup compacts a healthy DONE task: the timeline is gone and the verified ledger keeps its history.
    if (isTaskQueueDoneStatus(taskEntry?.status || null)
        && !fs.existsSync(path.join(eventsRoot, `${taskId}.jsonl`))
        && isTaskHistoryLedgerVerifiedPass(path.dirname(path.dirname(reviewsRoot)), taskId)) {
        return buildUnavailableReadinessResult({
            status: 'DONE', nextGate: null,
            title: 'Task is DONE and its history is compacted.',
            reason: 'Task history was compacted into the verified task ledger. Treat this task as terminal; no gate runs.',
            commands: []
        }, 'the task is reopened');
    }
    const workspaceSnapshotRequest = resolveWorkspaceSnapshotRequest(repoRoot, workspaceRequest);
    let summary: ReturnType<typeof buildNavigationTaskAuditSummary>;
    try {
        summary = buildNavigationTaskAuditSummary({
            taskId, repoRoot, eventsRoot, reviewsRoot, taskQueueEntries: taskEntries, workspaceSnapshotRequest
        });
    } catch (error) {
        return buildUnavailableReadinessResult(resolveWorkspaceAuthorityRejection(error), 'validation authority is restored');
    }
    if (isGatePassed(summary, 'completion-gate')) {
        // Presentation may prefetch read-only advisory data while navigation continues.
        // Only the final authenticated decision can authorize displaying that data.
        try { onCloseoutCandidate?.(); } catch { /* Advisory failures cannot change task routing. */ }
    }
    const frozenReviewPolicy = resolveFrozenReviewExecutionPolicyBinding(taskMode);
    const reviewPolicy = resolveReviewPolicy(preflight, workflowReviewPolicy, frozenReviewPolicy);
    const frozenReviewDependencyGraph = frozenReviewPolicy && preflight?.effective_review_snapshot
        ? assertEffectiveReviewSnapshotExecutionPolicyBinding(
            preflight.effective_review_snapshot as EffectiveReviewSnapshot,
            frozenReviewPolicy
        )
        : null;
    const timelineBoundReviewDependencyGraph = resolveTimelineBoundReviewDependencyGraph(
        eventsRoot,
        taskId,
        preflight,
        { repoRoot, preflightPath }
    );
    const reviewDependencyGraph = resolveCompiledReviewDependencyGraphFromPreflight(
        preflight,
        reviewPolicy.mode,
        timelineBoundReviewDependencyGraph ?? frozenReviewDependencyGraph,
        !!frozenReviewPolicy && hasCurrentReviewDependencyGraphContract(frozenReviewPolicy)
    );
    const validationInspection = isTaskQueueDoneStatus(taskEntry?.status || null) ? 'retained_completed' : 'active';
    let parentSuspendedMemo: boolean | undefined;
    const parentExecutionSuspended = () => parentSuspendedMemo ??= isTaskQueueSplitRequiredStatus(taskEntry?.status || null)
        || isDecomposedParentTask(taskEntry)
        || hasAuthenticatedStrictSplitDecision(repoRoot, taskId, taskEntry, taskMode, profileSummary);
    const inspectQualityChecklist = () => preflight && !parentExecutionSuspended()
        ? readQualityChecklistReadiness({
            repoRoot, reviewsRoot, taskId, preflight, preflightPath, preflightSha256,
            workflowConfig: workflowConfigRecord, inspection: validationInspection, effects, inspectionRetry
        }) : null;
    const startupDiagnostic = preflight && taskMode && resolveRulePackStage(rulePack) === 'TASK_ENTRY'
        && isTaskQueueActiveStatus(taskEntry?.status ?? null) && !isGatePassed(summary, 'review-phase')
        ? readStartupCycleReadiness(repoRoot, eventsRoot, taskId, taskModePath) : null;
    const pendingStartupDiagnostic = startupDiagnostic && !startupDiagnostic.ready
        && (startupDiagnostic.nextGate === 'handshake-diagnostics' || startupDiagnostic.nextGate === 'shell-smoke-preflight');
    const qualityChecklistReadiness = pendingStartupDiagnostic ? null : inspectQualityChecklist();
    // A pending effect is an unconditional read barrier below. Selection freshness cannot
    // affect that plan; inspect it on the following invocation after the effect has run.
    const taskFullSuite = effects.pendingPlan() || pendingStartupDiagnostic
        ? { config: loadFullSuiteValidationConfig(repoRoot), selection: { status: 'missing' as const, command: null, targets: [] } }
        : loadTaskFullSuiteConfig(repoRoot, taskId, null, workspaceSnapshotRequest);
    const fullSuiteConfig = bindFullSuiteValidationBarrier(
        taskFullSuite.config,
        reviewDependencyGraph
    );
    const fullSuiteTimeoutForecast = fullSuiteConfig.enabled
        ? buildFullSuiteTimeoutForecast(repoRoot, fullSuiteConfig)
        : null;
    const fullSuiteTimeoutForecastLine = fullSuiteTimeoutForecast
        ? formatFullSuiteTimeoutForecast(fullSuiteTimeoutForecast)
        : null;
    const fullSuiteNotRequiredForDocsOnly = isFullSuiteNotRequiredForDocsOnlyScope(preflight || {});
    const requiredReviewTypes = resolveNextStepRequiredReviewTypes(preflight);
    const fullSuiteNotRequiredForZeroDiffNoReviewableScope = hasZeroDiffNoReviewableScopeSuppression(preflight, requiredReviewTypes);
    const fullSuiteNotRequiredForCurrentScope = fullSuiteNotRequiredForDocsOnly || fullSuiteNotRequiredForZeroDiffNoReviewableScope;
    const semanticCycleResume = readSemanticCycleResumeRoutingState({
        repo_root: repoRoot,
        task_id: taskId,
        manifest_path: readinessArtifacts.paths.semanticCycleRebindPath,
        task_events_path: taskEventsPath,
        preflight_path: preflightPath
    });
    const semanticResumeReusable = semanticCycleResume.status === 'REUSABLE';
    const fullSuiteLifecycleGatePassed = isGatePassed(summary, 'full-suite-validation');
    const fullSuiteGateStatus = getGateStatus(summary, 'full-suite-validation');
    const fullSuiteCurrentArtifactMatchesCycle = fullSuiteArtifactMatchesCurrentCycle(
        readinessArtifacts.fullSuiteValidation,
        taskId,
        preflightPath,
        preflightSha256,
        summary,
        repoRoot
    );
    const fullSuiteProcessViolations = readinessArtifacts.fullSuiteValidation?.status === 'FAILED' ? []
        : taskTestProcessEvidenceViolations(taskFullSuite.selection.plan, readinessArtifacts.fullSuiteValidation, taskFullSuite.selection.legacyPlan,
            semanticResumeReusable && semanticCycleResume.accepted_full_suite);
    let fullSuiteExecutionArtifactAuthenticated = false;
    if (readinessArtifacts.fullSuiteValidation
        && ['PASSED', 'WARNED'].includes(String(readinessArtifacts.fullSuiteValidation.status))) {
        const events = readImmutableOrderedTaskEvents(path.join(eventsRoot, `${taskId}.jsonl`)).events;
        const query = navigationQueryForEvents(events);
        const type = summary.gates.find(gate => gate.gate === 'full-suite-validation')?.event_type ?? '';
        const native = query ? navigationLatestEvent(query, type)
            : [...events].reverse().find(event => event.event_type === type);
        const nativeDetails = isPlainRecord(native?.details) ? native.details : null;
        const artifactHash = summary.evidence.find(artifact => artifact.kind === 'full-suite-validation')?.sha256;
        fullSuiteExecutionArtifactAuthenticated = native?.actor === 'gate' && nativeDetails?.artifact_sha256 === artifactHash
            && nativeDetails?.command === readinessArtifacts.fullSuiteValidation.command;
        if (!fullSuiteExecutionArtifactAuthenticated)
            fullSuiteProcessViolations.push('Task test artifact integrity: authenticated hash or execution binding differs. Rerun task-test-validation for the selected own tests.');
    }
    const fullSuiteCurrentArtifactMatchesConfigIdentity = (taskFullSuite.selection.status === 'current' || fullSuiteNotRequiredForCurrentScope) && (!fullSuiteConfig.enabled
        || (
            readinessArtifacts.fullSuiteValidation != null
            && readinessArtifacts.fullSuiteValidation.enabled === true
            && String(readinessArtifacts.fullSuiteValidation.command || '').trim() === fullSuiteConfig.command
            && String(readinessArtifacts.fullSuiteValidation.placement || '').trim() === fullSuiteConfig.placement
        ));
    // Execution success controls admission; command/cycle identity also preserves failure repair routes.
    const fullSuiteCurrentArtifactMatchesConfig = fullSuiteCurrentArtifactMatchesConfigIdentity
        && (!fullSuiteConfig.enabled || readinessArtifacts.fullSuiteValidation?.status === 'FAILED' || !fullSuiteProcessViolations.length);
    const fullSuiteCurrentArtifactMatchesCycleAndConfig = fullSuiteCurrentArtifactMatchesCycle
        && fullSuiteCurrentArtifactMatchesConfig;
    const semanticFullSuiteReusable = isFullSuiteSatisfiedBySemanticCycleResume({
        semanticResumeReusable,
        acceptedFullSuite: semanticCycleResume.accepted_full_suite,
        currentConfigMatches: fullSuiteCurrentArtifactMatchesConfig
    });
    const fullSuiteCurrentGateStatus = semanticFullSuiteReusable
        ? 'PASS'
        : fullSuiteCurrentArtifactMatchesCycleAndConfig
            ? fullSuiteGateStatus
            : null;
    const fullSuiteLifecycleWarningPolicyPresent = hasFullSuiteTimeoutWarningLifecyclePolicy(
        repoRoot,
        taskId,
        readinessArtifacts.fullSuiteValidation
    );
    const fullSuiteWarningOnlyContinuationAccepted = isFullSuiteWarningOnlyContinuationArtifact(
        readinessArtifacts.fullSuiteValidation,
        fullSuiteCurrentArtifactMatchesCycleAndConfig,
        fullSuiteLifecycleGatePassed,
        fullSuiteLifecycleWarningPolicyPresent
    );
    const fullSuiteLifecyclePassArtifactAccepted = isFullSuiteLifecyclePassArtifactAccepted(
        readinessArtifacts.fullSuiteValidation,
        fullSuiteCurrentArtifactMatchesCycleAndConfig,
        fullSuiteLifecycleGatePassed
    );
    const fullSuiteGatePassed = !fullSuiteNotRequiredForCurrentScope && fullSuiteConfig.enabled && taskFullSuite.selection.status !== 'current'
        ? false : semanticFullSuiteReusable
        ? true
        : fullSuiteNotRequiredForDocsOnly
        ? hasAcceptedDocsOnlyFullSuiteSkipArtifact(
                reviewsRoot,
                taskId,
                fullSuiteConfig.command,
                preflightPath,
                preflightSha256,
                summary
            )
        : fullSuiteNotRequiredForZeroDiffNoReviewableScope
            ? true
            : fullSuiteLifecyclePassArtifactAccepted || fullSuiteWarningOnlyContinuationAccepted;
    // The shared workflow-config command can be another active task's selection: until this task has a current
    // selection, the navigator names no command to run and routes to the task test selection instead.
    const taskTestSelectionCurrent = taskFullSuite.selection.status === 'current';
    const fullSuiteSummary: NextStepFullSuiteSummary = {
        enabled: fullSuiteConfig.enabled,
        command: taskTestSelectionCurrent ? fullSuiteConfig.command : '',
        placement: fullSuiteConfig.placement,
        config_path: toRepoDisplayPath(repoRoot, resolveWorkflowConfigPath(repoRoot)),
        config_source: taskTestSelectionCurrent ? 'task_test_selection' : 'project_command_reference',
        recommended_timeout_seconds: taskTestSelectionCurrent ? fullSuiteTimeoutForecast?.recommended_timeout_seconds ?? null : null,
        timeout_forecast_note: taskTestSelectionCurrent ? fullSuiteTimeoutForecastLine : null,
        performance_guidance_note: taskTestSelectionCurrent ? formatFullSuitePerformanceGuidance(fullSuiteConfig.command) : null,
        note: (!taskTestSelectionCurrent
            ? 'No task test selection is current for this task; select this task\'s tests through the task-test-selection route. '
                + 'The shared workflow-config command is not shown: it may belong to another task. ' : '')
            + (fullSuiteConfig.enabled && fullSuiteNotRequiredForDocsOnly
            ? 'Task test validation is enabled, but this docs-only scope only requires a NOT_REQUIRED artifact.'
            : fullSuiteConfig.enabled && fullSuiteNotRequiredForZeroDiffNoReviewableScope
            ? 'Task test validation is enabled, but this BASELINE_ONLY pre-implementation scope has no reviewable diff and requires audited no-op evidence instead.'
            : fullSuiteConfig.enabled
            ? 'Task test validation is mandatory because the effective workflow config enables it.'
            : 'Task test validation is disabled in the effective workflow config.')
    };
    // Assessing project memory reads every live and template memory document. Only routes that report the summary
    // (or route closeout on the evidence) build it, once per invocation and inside the same read observation.
    const projectMemoryImpactArtifact = createProjectMemoryImpactLifecycleReader({
        repoRoot,
        taskId,
        preflightPath
    });
    let projectMemoryEvidence: ProjectMemoryImpactLifecycleEvidence | undefined;
    const readProjectMemoryEvidence = (): ProjectMemoryImpactLifecycleEvidence => {
        if (!projectMemoryEvidence) {
            projectMemoryEvidence = projectMemoryImpactArtifact.read();
        }
        return projectMemoryEvidence;
    };
    let projectMemorySummary: NextStepProjectMemorySummary | undefined;
    const readProjectMemorySummary = (): NextStepProjectMemorySummary => {
        if (!projectMemorySummary) {
            projectMemorySummary = buildProjectMemoryNextStepSummary(repoRoot, readProjectMemoryEvidence(), {
                taskId,
                preflightPath
            });
        }
        return projectMemorySummary;
    };
    const taskQueueFollowUpFingerprintIndex = buildTaskQueueFollowUpFingerprintIndex(taskEntries, taskId);
    const reviewStates = requiredReviewTypes.map((reviewType) => (
        readReviewArtifactState(
            reviewsRoot,
            taskId,
            reviewType,
            preflightPath,
            preflightSha256,
            preflight,
            repoRoot,
            taskQueueFollowUpFingerprintIndex,
            validationInspection
        )
    ));
    const contextRecoveryPins = new Map<string, string>();
    const contextAttemptsPrepared = new Set<string>();
    const fullSuiteTimedOutRetryAvailable = fullSuiteFailedTimeoutRetryAvailable(
        readinessArtifacts.fullSuiteValidation,
        fullSuiteTimeoutForecast
    );
    const currentFailedFullSuiteValidation = fullSuiteGateStatus === 'FAIL'
        && fullSuiteCurrentArtifactMatchesCycleAndConfig;
    const fullSuiteTimeoutPolicy = getFullSuiteTimeoutPolicy(readinessArtifacts.fullSuiteValidation);
    const fullSuiteTimeoutBlockerExhausted = isFullSuiteTimeoutBlockerExhaustedArtifact(
        readinessArtifacts.fullSuiteValidation,
        fullSuiteCurrentArtifactMatchesCycle && fullSuiteCurrentArtifactMatchesConfigIdentity
            && (readinessArtifacts.fullSuiteValidation?.status === 'FAILED' || fullSuiteExecutionArtifactAuthenticated)
    );
    const fullSuiteTimeoutRepairTaskProposal = getFullSuiteTimeoutRepairTaskProposal(fullSuiteTimeoutPolicy);
    const fullSuiteTimeoutRepairTaskMaterialized = isFullSuiteTimeoutRepairTaskMaterialized(
        repoRoot,
        reviewsRoot,
        taskEntries,
        fullSuiteTimeoutRepairTaskProposal,
        taskId,
        readinessArtifacts.paths.fullSuiteValidationPath
    );
    const fullSuiteManualRetryEvidence = readFullSuiteManualRetryEvidence({
        repoRoot,
        taskId,
        fullSuiteArtifact: readinessArtifacts.fullSuiteValidation,
        fullSuiteArtifactPath: readinessArtifacts.paths.fullSuiteValidationPath,
        preflightSha256,
        currentFailedFullSuite: currentFailedFullSuiteValidation
    });
    const fullSuiteTargetedDiagnosticEvidence = readFullSuiteTargetedDiagnosticEvidence({
        eventsRoot,
        taskId,
        currentFailedFullSuite: currentFailedFullSuiteValidation
    });
    const currentCompileGateTimestamp = String(
        summary.gates.find((gate: GateOutcome) => gate.gate === 'compile-gate')?.timestamp_utc || ''
    ).trim() || null;
    const interruptedFullSuiteRun = fullSuiteConfig.enabled && !fullSuiteGatePassed && !fullSuiteNotRequiredForCurrentScope
        ? readRecoverableFullSuiteValidationRunMarker(
            repoRoot,
            taskId,
            preflightPath,
            preflightSha256,
            currentCompileGateTimestamp
        )
        : null;
    const unresolvedFullSuiteRunMarkerPath = (() => {
        if (
            !fullSuiteConfig.enabled
            || fullSuiteGatePassed
            || fullSuiteNotRequiredForCurrentScope
            || interruptedFullSuiteRun
        ) {
            return null;
        }
        const markerPath = resolveFullSuiteValidationRunMarkerPath(repoRoot, taskId);
        return fs.existsSync(markerPath) ? normalizePath(markerPath) : null;
    })();
    const reviewGateAlreadyPassed = isGatePassed(summary, 'required-reviews-check');
    const latestReviewGatePassSequence = reviewGateAlreadyPassed
        ? readLatestTaskEventSequence(eventsRoot, taskId, ['REVIEW_GATE_PASSED', 'REVIEW_GATE_PASSED_WITH_OVERRIDE'])
        : null;
    const latestCompilePassSequence = reviewGateAlreadyPassed
        ? readLatestTaskEventSequence(eventsRoot, taskId, ['COMPILE_GATE_PASSED'])
        : null;
    // A failed finalization after validation PASS keeps the review cycle current; the
    // exact completion-gate retry revalidates it.
    const latestCompletionFailureSequence = reviewGateAlreadyPassed
        ? readLatestTaskEventSequence(eventsRoot, taskId, ['COMPLETION_GATE_FAILED'], isValidatedCompletionFinalizationFailure)
        : null;
    const linkageCloseoutRecoveryActive = reviewGateAlreadyPassed && latestCompletionFailureSequence != null
        && readCloseoutLinkageRecovery(repoRoot, taskId, preflightPath, path.join(eventsRoot, `${taskId}.jsonl`)) !== null;
    const reviewSatisfiedForCloseout = (state: ReviewArtifactState): boolean => (
        reviewStateHasSatisfiedEvidence(repoRoot, eventsRoot, taskId, state)
        || Boolean(linkageCloseoutRecoveryActive && state.ready && state.contextExists && state.domainScopeCurrent && !state.failed)
    );
    const postReviewGateFreshnessRecoveryActive = Boolean(
        reviewGateAlreadyPassed
        && latestReviewGatePassSequence != null
        && (
            (
                latestCompilePassSequence != null
                && latestCompilePassSequence > latestReviewGatePassSequence
            )
            || (
                latestCompletionFailureSequence != null
                && latestCompletionFailureSequence > latestReviewGatePassSequence
            )
        )
    );
    const postReviewGateFreshnessRecoveryReason = latestCompletionFailureSequence != null
        && latestReviewGatePassSequence != null
        && latestCompletionFailureSequence > latestReviewGatePassSequence
        ? `COMPLETION_GATE_FAILED seq ${latestCompletionFailureSequence} followed review gate pass seq ${latestReviewGatePassSequence}`
        : latestCompilePassSequence != null
            && latestReviewGatePassSequence != null
            && latestCompilePassSequence > latestReviewGatePassSequence
            ? `COMPILE_GATE_PASSED seq ${latestCompilePassSequence} followed review gate pass seq ${latestReviewGatePassSequence}`
            : 'post-review closeout recovery needs current-cycle review binding';
    const reviewGateOverrideSkippedReviewTypes = reviewGateAlreadyPassed
        ? readLatestReviewGateOverrideSkippedReviewTypes(eventsRoot, taskId)
        : new Set<string>();
    const reviewLaunchPlan = applyFullSuiteReadinessToReviewLaunchPlan(
        buildNextStepReviewLaunchPlan({
            requiredReviewTypes,
            policyMode: reviewPolicy.mode,
            dependencyGraph: reviewDependencyGraph,
            requiredReviews: summary.required_reviews,
            reviewStates,
            isSatisfied: (state) => (
                reviewGateOverrideSkippedReviewTypes.has(normalizeReviewTypeValue(state.reviewType) || '')
                || isReviewSatisfiedBySemanticCycleResume({
                    reviewType: state.reviewType,
                    ordinarySatisfied: reviewSatisfiedForCloseout(state as ReviewArtifactState),
                    semanticResumeReusable,
                    acceptedReviewTypes: semanticCycleResume.accepted_review_types
                })
            ),
            isCurrentFailed: (state) => reviewStateHasCurrentRecordedEvidence(repoRoot, eventsRoot, taskId, state as ReviewArtifactState)
        }),
        fullSuiteConfig.enabled,
        fullSuiteConfig.placement,
        fullSuiteNotRequiredForCurrentScope,
        fullSuiteCurrentGateStatus
    );
    const reviewTrust = readReviewTrust(reviewsRoot, taskId, requiredReviewTypes, summary.scope_category);
    const reviewSummary: NextStepReviewSummary = {
        required_reviews: requiredReviewTypes,
        review_execution_policy_mode: reviewPolicy.mode,
        review_execution_policy_source: reviewPolicy.source,
        ...findingPolicySummary,
        launchable_review_types: reviewLaunchPlan.launchable_review_types,
        blocked_review_lanes: toNextStepBlockedReviewLanes(reviewLaunchPlan),
        failed_review_type: reviewLaunchPlan.failed_review_type,
        next_review_type: reviewLaunchPlan.next_review_type,
        blocked_review_dependencies: reviewLaunchPlan.blocked_review_dependencies,
        ordinary_doc_review_skips: getOrdinaryDocReviewSkips(preflight),
        trust: reviewTrust,
        trust_note: reviewTrust?.visible_summary_line || (
            requiredReviewTypes.length > 0
                ? 'Review trust is unavailable until required review receipts exist.'
                : null
        )
    };
    const coreArtifacts = artifactState(
        repoRoot,
        buildNextStepCoreArtifactSpecs(
            readinessArtifacts,
            projectMemoryImpactArtifact.required ? projectMemoryImpactArtifact.artifact_path : null
        )
    );
    const filteredMissingArtifacts = filterNotRequiredCoreMissingArtifacts(coreArtifacts.missing, {
        fullSuiteRequired: fullSuiteConfig.enabled && !fullSuiteNotRequiredForCurrentScope,
        compileGateRequired: summary.gates.some((gate) => gate.gate === 'compile-gate'),
        completionGatePassed: isGatePassed(summary, 'completion-gate')
    });

    const sourceRuntimeStaleness = detectSourceCheckoutRuntimeStaleness(repoRoot);
    // Register recovery after earlier planned effects and stop at their shared barrier. A restored file is
    // published only after the read snapshot closes, then navigation inspects the original checks again.
    let contextRecoveryScheduled = false;
    if (isGatePassed(summary, 'review-phase')) {
        const damaged = reviewStates.filter(state => !state.contextCurrent || (state.receiptExists && !state.receiptContractCurrent)
            || (!state.receiptExists && state.contextExists));
        if (damaged.length) {
            for (const { state, sha256, copyAvailable, launchPrepared } of findReviewContextRecoveryCandidates({ repoRoot, eventsRoot, taskId, states: damaged })) {
                contextRecoveryPins.set(state.reviewType, sha256);
                if (launchPrepared) contextAttemptsPrepared.add(state.reviewType);
                if (!copyAvailable) continue;
                contextRecoveryScheduled = true;
                const damagedSha256 = readReviewArtifactFileSha256(state.contextPath);
                effects.run({
                    kind: 'restore-review-context-copy',
                    summary: `Restore the authenticated ${state.reviewType} review context`,
                    input: { task_id: taskId, review_type: state.reviewType, context_sha256: sha256, damaged_sha256: damagedSha256 },
                    preview: () => false,
                    executeAfterReadBarrier: true,
                    execute: () => {
                        const current = findRestorableReviewContexts({ repoRoot, eventsRoot, taskId, states: [state] });
                        if (!current.some(candidate => candidate.sha256 === sha256)
                            || !restoreReviewContextCopy({ repoRoot, taskId, reviewType: state.reviewType, contextPath: state.contextPath },
                                sha256, damagedSha256)) {
                            throw new NextStepEffectPlanStaleError('Review-context recovery evidence changed. Rerun next-step inspection.');
                        }
                        return true;
                    }
                });
            }
        }
    }
    const resultBase = {
        taskId,
        navigatorCommand,
        missingArtifacts: filteredMissingArtifacts,
        presentArtifacts: coreArtifacts.present,
        fullSuite: fullSuiteSummary,
        review: reviewSummary,
        profile: profileSummary,
        markdownWorkingPlan,
        optionalSkillSelection: optionalSkillSelectionSummary,
        taskStartGuidance: buildNextStepTaskStartGuidance({
            optionalSkillSelection: optionalSkillSelectionSummary,
            preflight
        }),
        qualityChecklist: qualityChecklistReadiness
            ? buildNextStepQualityChecklistSummary(qualityChecklistReadiness) : null,
        auditStatus: summary.status,
        warnings: [] as string[],
        sourceRuntimeStaleness
    };
    const buildRouteResult = (params: Omit<Parameters<typeof buildResult>[0], 'projectMemory'>): NextStepResult => buildResult({
        ...params,
        projectMemory: params.nextGate !== null && PROJECT_MEMORY_SUMMARY_FREE_GATES.has(params.nextGate)
            ? null : readProjectMemorySummary()
    });
    // No gate can append to a timeline that fails integrity, so every later route (effects included) would repeat.
    const timelineIntegrityRoute = summary.integrity_status === 'FAILED'
        ? readTaskTimelineIntegrityRoute(taskEventsPath, taskId, cliPrefix) : null;
    if (timelineIntegrityRoute) {
        return buildRouteResult({ ...resultBase, ...timelineIntegrityRoute });
    }
    const draftRefusal = readTaskQueueDraftStartRefusal(taskId, taskEntry?.status ?? null);
    if (draftRefusal) {
        return buildRouteResult({ ...resultBase, status: 'BLOCKED', nextGate: null, decision: 'operator',
            title: 'Wait for the operator to promote the draft.', reason: draftRefusal, commands: [] });
    }
    if (taskMode) {
        const modeEntry = readInvocationVerifiedEventIndex(taskEventsPath, taskId)?.byType.TASK_MODE_ENTERED?.at(-1);
        const pendingScopeDetails = modeEntry?.details;
        const pendingScopeHint = isPlainRecord(pendingScopeDetails) ? pendingScopeDetails.pending_coherent_scope : null;
        if (modeEntry) {
            const pendingScopeRoute = resolvePendingCoherentScopeRoute({ repoRoot, taskId, taskModePath, timelinePath: taskEventsPath,
                plannedFiles: () => getTaskModePlannedChangedFiles(taskMode), hasPendingHint: isPlainRecord(pendingScopeHint), cliPrefix });
            if (pendingScopeRoute) {
                if (pendingScopeRoute.nextGate === 'restart-coherent-cycle'
                    && workflowConfigRecord?.project_validation !== undefined) {
                    try { readProjectValidationAuthority(repoRoot); }
                    catch (error) {
                        const authorityRoute = resolveWorkspaceAuthorityRejection(error);
                        return buildRouteResult({ ...resultBase, ...authorityRoute, commands: authorityRoute.commands ?? [] });
                    }
                }
                return buildRouteResult({ ...resultBase, ...pendingScopeRoute });
            }
        }
    }
    const initialEffectRoute = buildPendingNextStepEffectRoute({
        customPreflightFlag,
        effects,
        repoRoot,
        eventsRoot,
        reviewsRoot,
        taskId,
        cliPrefix
    });
    if (initialEffectRoute) {
        return buildRouteResult({
            ...resultBase,
            status: initialEffectRoute.status,
            nextGate: initialEffectRoute.nextGate,
            title: initialEffectRoute.title,
            reason: initialEffectRoute.reason,
            commands: initialEffectRoute.commands
        });
    }
    if (contextRecoveryScheduled) {
        return buildRouteResult({ ...resultBase, status: 'BLOCKED', nextGate: 'next-step',
            title: 'Recheck the restored review context.', reason: 'The guarded recovery is ready to publish.',
            commands: [buildCommand('Rerun next-step', navigatorCommand)] });
    }
    const decisionProjectionBinding = Object.freeze({
        source: 'authenticated-resolution-context' as const,
        taskId,
        taskModePath: toRepoDisplayPath(repoRoot, taskModePath),
        preflightSha256
    });
    const selectProjectedDecisionRoute = createNextStepDecisionRouteCoordinator(decisionProjectionBinding);
    // After REVIEW_GATE_PASSED the review lifecycle guard refuses every review-phase write until a fresh cycle
    // starts. Recovering lost review evidence there must not suggest a command that refuses: the existing way
    // out is restart-coherent-cycle, which rebuilds ordered evidence and fresh reviews. Only evaluated when a
    // review-phase route is about to be returned after the gate passed, so ordinary routing does no extra work.
    const closedReviewCycleRoute = (route: NextStepDecisionRoutePayload): NextStepDecisionRoutePayload => {
        if (!reviewGateAlreadyPassed || !route.nextGate || !CLOSED_CYCLE_REVIEW_PHASE_GATES.has(route.nextGate) || !preflight) return route;
        // For a proven lost context, the narrow restart reruns compile before opening any review-phase gate.
        // The restart itself rechecks this evidence and the unchanged workspace; the lifecycle guard is unchanged.
        if (route.nextGate === 'restart-review-cycle'
            && route.commands.some(entry => entry.command.includes('--review-evidence-only'))
            && reviewStates.some(candidate => {
                const pin = contextRecoveryPins.get(candidate.reviewType);
                return candidate.receiptExists && pin && readReviewArtifactFileSha256(candidate.contextPath) !== pin
                    && route.commands.some(entry => entry.command.includes(`--review-type "${candidate.reviewType}"`))
                    && hasAuthenticatedPassedReceiptForLostContext({ repoRoot, reviewsRoot, taskId,
                        reviewType: candidate.reviewType, contextSha256: pin });
            })) return route;
        // The user-approved restart-review-cycle (operator decision 5) reopens the closed gate itself: it reruns
        // preflight and compile before any review-phase write, so the guard no longer refuses its reviews.
        if (route.nextGate === 'restart-review-cycle'
            && route.commands.some((entry) => /\s--review-restart-approved\s/u.test(entry.command))) return route;
        const guard = getReviewLifecycleGuard(repoRoot, taskId, route.nextGate, 'review_phase');
        if (guard.status !== 'BLOCK') return route;
        return {
            status: 'BLOCKED',
            nextGate: 'restart-coherent-cycle',
            title: 'Restart the coherent cycle: the review stage already passed.',
            reason: `The task timeline already contains ${guard.blocking_event || 'REVIEW_GATE_PASSED'}, so '${route.nextGate}' `
                + 'would refuse to append late review-phase evidence. '
                + `It was needed because: ${route.reason} `
                + 'Run restart-coherent-cycle to start a fresh ordered cycle; the required reviews then run again from current evidence.',
            commands: [buildCommand('Restart coherent cycle', buildCoherentCycleRestartCommand(
                repoRoot, taskId, preflightCommandPath, taskModePath, null, null, {
                    requiresOperatorConfirmation: taskMode?.orchestrator_work === true || taskMode?.workflow_config_work === true,
                    taskIntent: restartTaskIntent
                }))]
        };
    };
    const diagnosticTaskModeParts = buildTaskModePathCommandParts(repoRoot, taskId, taskModePath);
    const diagnosticTaskModeFlag = diagnosticTaskModeParts.map(flag => ` ${flag}`).join('');
    const handshakeDiagnosticsCommand = `${cliPrefix} gate handshake-diagnostics --task-id "${taskId}"${diagnosticTaskModeFlag} --repo-root "."`;
    const shellSmokePreflightCommand = `${cliPrefix} gate shell-smoke-preflight --task-id "${taskId}"${diagnosticTaskModeFlag} --repo-root "."`;
    const startupEvidenceRestartCommand = (requiresReviewRestartApproval = false): string => buildCoherentCycleRestartCommand(
        repoRoot, taskId, preflightCommandPath, taskModePath, null, null, {
            requiresReviewRestartApproval,
            requiresOperatorConfirmation: taskMode?.orchestrator_work === true || taskMode?.workflow_config_work === true,
            taskIntent: restartTaskIntent
        });
    // classify-change, compile-gate and completion-gate verify the startup evidence files. Lost or corrupt startup
    // evidence is rebuilt by Garda instead of letting that gate refuse (operator decision 2026-11-04). Evaluated only
    // when one of these gates is about to be named, so other routes do no extra work.
    const lostStartupEvidenceRoute = (route: NextStepDecisionRoutePayload): NextStepDecisionRoutePayload => {
        if (!route.nextGate || !(STARTUP_EVIDENCE_VERIFYING_GATES.has(route.nextGate) || route.nextGate === 'restart-coherent-cycle')
            || !startupEvidenceFileMayBeLost(reviewsRoot, taskId, taskEventsPath)) return route;
        const recovery = readStartupEvidenceRecovery({ repoRoot, taskId, taskModePath, timelinePath: taskEventsPath });
        if (!recovery) return route;
        const reason = `${recovery.violations.join(' ')} ${recovery.guidance} `
            + `('${route.nextGate}' would refuse on this startup evidence.)`;
        if (!recovery.recoverable) {
            // Only the operator can continue; the command is the side-effect-free preview of that reset.
            return {
                status: 'BLOCKED', nextGate: 'startup-evidence-recovery',
                title: 'Recover lost or corrupt startup evidence with the operator.', reason,
                commands: [buildCommand('Preview task reset after preserving evidence',
                    `${cliPrefix} gate task-reset --task-id ${quoteCommandValue(taskId)} --reopen --dry-run --repo-root "."`)]
            };
        }
        // A missing or corrupt classified preflight never yields the restart here: readStartupEvidenceRecovery then
        // rebuilds the startup chain first and classify-change classifies the preflight again after it.
        const command = recovery.nextGate === 'restart-coherent-cycle'
            ? buildCommand('Restart coherent cycle', startupEvidenceRestartCommand())
            : recovery.nextGate === 'handshake-diagnostics'
                ? buildCommand('Run handshake diagnostics', handshakeDiagnosticsCommand)
                : buildCommand('Run shell smoke preflight', shellSmokePreflightCommand);
        return {
            status: 'BLOCKED', nextGate: recovery.nextGate,
            title: 'Rebuild lost or corrupt startup evidence.', reason, commands: [command]
        };
    };
    const buildDecisionRouteResult = (
        candidate: NextStepDecisionRoutePayload,
        overrides: { qualityChecklist?: NextStepQualityChecklistSummary | null; review?: NextStepReviewSummary } = {}
    ): NextStepResult => {
        const route = lostStartupEvidenceRoute(closedReviewCycleRoute(candidate));
        return buildRouteResult({
        ...resultBase,
        status: route.status,
        nextGate: route.nextGate,
        title: route.title,
        reason: route.reason + (route.status === 'DONE' ? ' ' + recordedOutOfScopeNotice(repoRoot, taskId) : ''),
        commands: route.commands,
        missingArtifacts: route.missingArtifacts ?? resultBase.missingArtifacts,
        presentArtifacts: route.presentArtifacts ?? coreArtifacts.present,
        reviewCycleBlock: route.reviewCycleBlock ?? null,
        finalReport: route.finalReport ?? null,
        decision: route.decision ?? null,
        ...overrides
        });
    };
    const taskMetadataValidationRoute: NextStepDecisionRoutePayload | null = taskRequiredReviewDeclarationError
        ? {
            status: 'BLOCKED',
            nextGate: 'task-metadata-validation',
            title: taskRequiredReviewUnavailable
                ? 'Resolve the unavailable required review capability.'
                : taskRequiredReviewSelectionStale ? 'Recover the omitted required review lanes.'
                : 'Correct the TASK.md required-review declaration.',
            reason: taskRequiredReviewUnavailable
                ? `${taskRequiredReviewDeclarationError} Ask the operator to either enable the named lane through the existing ` +
                    '`review-capabilities enable` workflow (with its required live skill), or approve a change to the task\'s required reviews, then rerun next-step.'
                : taskRequiredReviewSelectionStale ? taskRequiredReviewDeclarationError :
                `${taskRequiredReviewDeclarationError} Correct the task notes to the exact form ` +
                '`Required reviews: lane, lane.` while preserving every required lane, then rerun the navigator before classify-change.',
            commands: taskRequiredReviewSelectionStale ? [buildCommand('Refresh preflight',
                buildAuthenticatedScopeClassifyChangeCommand({
                    repoRoot, cliPrefix, taskId, taskMode, taskModePath, preflightCommandPath, rulePackCommandPath,
                    includePlannedScope: false, taskIntent: restartTaskIntent, taskQueueEntries: taskEntries,
                    changedFiles: getPreflightRefreshCommandChangedFiles({
                        repoRoot, taskMode, preflight, workspaceSnapshotRequest,
                        fallbackChangedFiles: getPreflightRefreshChangedFiles(repoRoot, taskMode, preflight)
                    })
                }))] : []
        }
        : null;
    const taskMetadataValidationDecision = selectProjectedDecisionRoute(
        'task-metadata-validation',
        'normal',
        taskRequiredReviewSelectionStale ? null : taskMetadataValidationRoute
    );
    if (taskMetadataValidationDecision) {
        return buildDecisionRouteResult(taskMetadataValidationDecision);
    }
    let noPreflightCurrentSnapshot: CurrentGitWorkspaceSnapshot | null | undefined;
    const readNoPreflightCurrentSnapshot = (): CurrentGitWorkspaceSnapshot | null => {
        if (noPreflightCurrentSnapshot === undefined) {
            noPreflightCurrentSnapshot = readCurrentGitWorkspaceSnapshot(
                repoRoot,
                true,
                workspaceSnapshotRequest
            );
        }
        return noPreflightCurrentSnapshot;
    };
    const buildCurrentProtectedScopeTaskModeRestartRoute = (): NextStepDecisionRoutePayload | null => {
        const currentProtectedScope = readCurrentProtectedScopeBeforePreflight(
            repoRoot,
            readNoPreflightCurrentSnapshot(),
            () => readCurrentGitWorkspaceSnapshot(repoRoot, true, workspaceSnapshotRequest),
            taskMode
        );
        const currentProtectedScopeNeedsTaskModeRestart = currentProtectedScope
            && (
                taskMode?.orchestrator_work !== true
                || (currentProtectedScope.workflowConfigFiles.length > 0 && taskMode?.workflow_config_work !== true)
            );
        if (!currentProtectedScope || !currentProtectedScopeNeedsTaskModeRestart) {
            return null;
        }
        const protectedScopeList = currentProtectedScope.protectedFiles.join(', ');
        const missingFlagLabel = currentProtectedScope.workflowConfigFiles.length > 0 && taskMode?.workflow_config_work !== true
            ? '--orchestrator-work --workflow-config-work'
            : '--orchestrator-work';
        if (isGardaSelfGuardDenyAgentEntry(repoRoot)) {
            return {
                status: 'BLOCKED',
                nextGate: 'operator-maintenance',
                title: 'Garda self-guard blocks agent-owned protected control-plane work.',
                reason:
                    `The current workspace already contains protected Garda control-plane files before classify-change: ${protectedScopeList}. ` +
                    formatInstalledBundleMaintenanceGuidance(cliPrefix, taskId),
                commands: [
                    buildCommand('Inspect Garda installation', `${cliPrefix} doctor --target-root "."`)
                ]
            };
        }
        if (
            currentProtectedScope.workflowConfigFiles.length > 0
            && !taskMetadataAllowsWorkflowConfigWork(taskEntry)
        ) {
            const taskResetAvailability = resolveTaskResetAvailability(repoRoot);
            return taskResetAvailability.enabled
                ? {
                    status: 'BLOCKED',
                    nextGate: 'task-reset',
                    decision: 'operator',
                    title: 'Reset stale task mode after an operator workflow-config update.',
                    reason:
                        `The current workspace contains operator-approved workflow-config updates outside this task's ownership: ${protectedScopeList}. ` +
                        'Ask the operator to reset the stale lifecycle evidence for rerun, then rerun next-step to enter task mode against the approved config baseline.',
                    commands: [
                        buildCommand(
                            'Reset task for fresh workflow-config baseline',
                            `${cliPrefix} gate task-reset --task-id "${taskId}" --reopen --confirm --repo-root "."`
                        )
                    ]
                }
                : {
                    status: 'BLOCKED',
                    nextGate: 'operator-maintenance',
                    title: 'Enable audited task reset for workflow-config baseline recovery.',
                    reason:
                        `The current workspace contains operator-approved workflow-config updates outside this task's ownership: ${protectedScopeList}. ` +
                        'Audited task reset must be enabled before the stale task-mode baseline can be replaced.',
                    commands: [
                        buildCommand('Enable task reset', taskResetAvailability.remediationCommand)
                    ]
                };
        }
        return {
            status: 'BLOCKED',
            nextGate: 'enter-task-mode',
            title: 'Restart task mode for protected scope before classify.',
            reason:
                `The current workspace already contains protected orchestrator control-plane files before classify-change: ${protectedScopeList}. ` +
                `Task-mode evidence must declare ${missingFlagLabel} before protected scope is classified; fresh operator approval is required.`,
            commands: [
                buildCommand(
                    currentProtectedScope.workflowConfigFiles.length > 0
                        ? 'Restart task mode with workflow-config work'
                        : 'Restart task mode with orchestrator work',
                    buildOrchestratorWorkRestartCommand(
                        repoRoot,
                        cliPrefix,
                        taskId,
                        taskMode,
                        currentProtectedScope.changedFiles,
                        currentProtectedScope.workflowConfigFiles.length > 0
                    )
                )
            ]
        };
    };

    const taskIdCaseMismatchRoute = resolveTaskIdCaseMismatchDecisionRoute({
        requestedTaskId: taskId,
        taskIdCaseMismatch,
        cliPrefix,
        presentArtifacts: coreArtifacts.present
    });
    const taskIdCaseMismatchDecision = selectProjectedDecisionRoute(
        'task-id-casing',
        'normal',
        taskIdCaseMismatchRoute
    );
    if (taskIdCaseMismatchDecision) {
        return buildDecisionRouteResult(taskIdCaseMismatchDecision);
    }

    const fullSuiteRepairChildRoute = (() => {
        const repairChildHandoff = findFullSuiteRepairChildHandoffState(
            repoRoot,
            taskId,
            reviewsRoot,
            eventsRoot,
            taskEntries
        );
        if (!repairChildHandoff) {
            return null;
        }
        const repairEvidence = repairChildHandoff.decomposition.ready
            ? readFullSuiteRepairTaskMaterializationEvidence({
                repoRoot,
                reviewsRoot,
                taskId: repairChildHandoff.parent_task_id,
                fullSuiteArtifactPath: repairChildHandoff.full_suite_artifact_path,
                childTaskId: taskId,
                childTaskIds: repairChildHandoff.decomposition.child_task_ids
            })
            : null;
        if (!repairChildHandoff.decomposition.ready || !repairEvidence?.materialized) {
            const reason = !repairChildHandoff.decomposition.ready
                ? repairChildHandoff.decomposition.violations.join(' ')
                : repairEvidence?.reason || 'task test repair materialization evidence is missing';
            return {
                status: 'BLOCKED',
                nextGate: 'full-suite-repair-child-handoff',
                title: 'Complete the linked task test repair handoff before executing this child.',
                reason:
                    `Repair child ${taskId} is linked from parent ${repairChildHandoff.parent_task_id}, but its authenticated ` +
                    `one-or-more-child repair handoff is not current. ${reason} ` +
                    'Do not enter task mode, classify, compile, review, or complete the repair child until the parent materializes the validated handoff.',
                commands: [
                    buildCommand(
                        'Continue repair parent handoff',
                        `${cliPrefix} next-step "${repairChildHandoff.parent_task_id}" --repo-root "."`
                    )
                ]
            } satisfies NextStepDecisionRoutePayload;
        }
        if (!repairEvidence.scoped_handoff || !repairEvidence.child_scopes) {
            return {
                status: 'BLOCKED',
                nextGate: 'full-suite-repair-child-scope',
                title: 'Migrate the repair handoff to immutable child scopes before executing this child.',
                reason:
                    `Repair child ${taskId} is linked from parent ${repairChildHandoff.parent_task_id}, but the `
                    + 'materialized handoff predates scoped child isolation. Restore or migrate the suspended parent WIP; '
                    + 'do not rematerialize over a legacy suspended capture.',
                commands: [
                    buildCommand(
                        'Continue repair parent recovery',
                        `${cliPrefix} next-step "${repairChildHandoff.parent_task_id}" --repo-root "."`
                    )
                ]
            } satisfies NextStepDecisionRoutePayload;
        }
        if (!sameRepairChildScopes(
            repairEvidence.child_scopes,
            repairChildHandoff.decomposition.child_scopes
        )) {
            return {
                status: 'BLOCKED',
                nextGate: 'full-suite-repair-child-scope',
                title: 'Restore the immutable child scope declarations used by the materialized handoff.',
                reason:
                    `Repair child ${taskId} scope declarations changed after parent `
                    + `${repairChildHandoff.parent_task_id} suspended WIP. The materialized scope binding is immutable.`,
                commands: []
            } satisfies NextStepDecisionRoutePayload;
        }
        const repairScopeViolations = validateRepairChildChangedFiles(
            repairEvidence.child_scopes,
            taskId,
            getPreflightChangedFilesForReviewRemediation(preflight)
        );
        if (repairScopeViolations.length > 0) {
            return {
                status: 'BLOCKED',
                nextGate: 'full-suite-repair-child-scope',
                title: 'Return the repair child to its immutable isolated file scope.',
                reason:
                    `${repairScopeViolations.join(' ')} The suspended parent WIP remains isolated and must not be `
                    + 'absorbed into this repair child.',
                commands: []
            } satisfies NextStepDecisionRoutePayload;
        }
        return null;
    })();
    const fullSuiteRepairChildDecision = selectProjectedDecisionRoute(
        'full-suite-repair-child',
        'normal',
        fullSuiteRepairChildRoute
    );
    if (fullSuiteRepairChildDecision) {
        return buildDecisionRouteResult(fullSuiteRepairChildDecision);
    }

    let splitRequiredReviewCycleContinuationAssessment:
        ReturnType<typeof assessReviewCycleContinuationEvidence> | null = null;
    if (isTaskQueueSplitRequiredStatus(taskEntry?.status || null)) {
        const splitRequiredLatch = readSplitRequiredLatchEvidence({
            reviewsRoot,
            eventsRoot,
            taskId
        });
        if (splitRequiredLatch.valid && splitRequiredLatch.guard_kind === 'review_cycle') {
            try {
                const reviewCycleGuardResult = readReviewCycleGuardEvaluation(repoRoot, eventsRoot, taskId);
                const pendingRequiredReviewTypes = requiredReviewTypes.filter((reviewType) => {
                    const state = reviewStates.find((candidate) => candidate.reviewType === reviewType);
                    return !state || !reviewSatisfiedForCloseout(state);
                });
                splitRequiredReviewCycleContinuationAssessment = assessReviewCycleContinuationEvidence({
                    repoRoot,
                    reviewsRoot,
                    eventsRoot,
                    taskId,
                    evaluation: reviewCycleGuardResult.evaluation,
                    reviewPhase: {
                        required_review_types: requiredReviewTypes,
                        pending_required_review_types: pendingRequiredReviewTypes
                    }
                });
            } catch {
                splitRequiredReviewCycleContinuationAssessment = null;
            }
        }
    }

    const currentNoOpEvidence = preflight && preflightRequiresAuditedNoOp(preflight)
        ? getNoOpEvidence(repoRoot, taskId, '', preflightCommandPath)
        : null;
    const currentNoOpEventSha256 = currentNoOpEvidence?.evidence_status === 'PASS'
        ? getCurrentNoOpEventSha256(repoRoot, taskId, currentNoOpEvidence, eventsRoot)
        : null;
    const allowAuditedNoOpRecovery = !!currentNoOpEventSha256
        && hasPassedCompletionBeforeNoOpEvent(eventsRoot, taskId, currentNoOpEventSha256);
    const taskQueueTerminalRoute = resolveTaskQueueTerminalDecisionRoute({
        repoRoot,
        reviewsRoot,
        eventsRoot,
        taskId,
        cliPrefix,
        taskEntries,
        taskEntry,
        completionGatePassed: isGatePassed(summary, 'completion-gate'),
        latestCompletionCurrent: isLatestCompletionCurrent(eventsRoot, taskId),
        allowAuditedNoOpRecovery,
        finalReportContractReady: summary.final_report_contract.status === 'READY',
        finalReportContractBlocker: summary.final_report_contract.blocker || null,
        summaryBlockers: summary.blockers.map((blocker) => `${blocker.gate}: ${blocker.reason}`),
        filteredMissingArtifacts,
        corePresentArtifacts: coreArtifacts.present,
        fullSuiteArtifactPath: readinessArtifacts.paths.fullSuiteValidationPath,
        reviewCycleContinuationAssessment: splitRequiredReviewCycleContinuationAssessment,
        effects
    });
    const taskQueueTerminalEffectRoute = buildPendingNextStepEffectRoute({
        customPreflightFlag,
        effects,
        repoRoot,
        eventsRoot,
        reviewsRoot,
        taskId,
        cliPrefix
    });
    const taskQueueTerminalDecision = selectProjectedDecisionRoute(
        'task-queue-terminal',
        isTaskQueueSplitRequiredStatus(taskEntry?.status || null) ? 'split' : 'normal',
        taskQueueTerminalEffectRoute ?? taskQueueTerminalRoute
    );
    if (taskQueueTerminalDecision) {
        return buildDecisionRouteResult(taskQueueTerminalDecision);
    }

    const noOpPathFlags = buildGatePathCommandParts({
        preflight_path: preflightCommandPath, rule_pack_path: rulePackCommandPath
    }).join(' ');
    const auditedNoOpCommand = `${cliPrefix} gate record-no-op --task-id "${taskId}" --classification "AUDIT_ONLY"`
        + ` --reason "<operator-approved no-op rationale>" ${noOpPathFlags}${diagnosticTaskModeFlag} --repo-root "."`;
    let auditedNoOpRebindRoute: NextStepDecisionRoutePayload | null = null;
    if (currentNoOpEvidence?.evidence_status === 'PASS') {
        if (!currentNoOpEventSha256) {
            auditedNoOpRebindRoute = {
                status: 'BLOCKED',
                nextGate: 'record-no-op',
                title: 'Record current audited no-op event.',
                reason: 'The no-op artifact has no current integrity-bound NO_OP_RECORDED event. Record it again, then rerun the downstream gates through next-step.',
                commands: [buildCommand(
                    'Record current audited no-op event',
                    auditedNoOpCommand
                )]
            };
        }
    }

    let completedCloseoutDecisionRoute: NextStepDecisionRoutePayload | null = null;
    if (!auditedNoOpRebindRoute
        && isGatePassed(summary, 'completion-gate')
        && isLatestCompletionCurrent(eventsRoot, taskId)) {
        const hasFinalCloseoutArtifact = fs.existsSync(readinessArtifacts.paths.finalCloseoutJsonPath)
            || fs.existsSync(readinessArtifacts.paths.finalCloseoutMarkdownPath);
        const postDoneDrift = hasFinalCloseoutArtifact
            ? readPostDoneWorkspaceDriftDecision(
                repoRoot,
                preflight,
                readinessArtifacts.paths.docImpactPath,
                readinessArtifacts.paths.finalCloseoutJsonPath,
                workspaceSnapshotRequest
            )
            : { blocked: false, reason: 'No materialized final closeout artifact exists yet.' };
        const queueDone = isTaskQueueDoneStatus(taskEntry?.status ?? null);
        const publicationPending = !postDoneDrift.blocked && summary.blockers.length === 1
            && summary.blockers[0].gate === 'materialize-review-follow-up-tasks';
        const groupedCompletion = readGroupedCompletionMarker(eventsRoot, taskId);
        completedCloseoutDecisionRoute = groupedCompletion && !groupedCompletion.authorized ? {
            status: 'BLOCKED', nextGate: 'completion-gate', title: 'Resume grouped completion validation.',
            reason: 'The grouped completion PASS was recorded before its prepublication audit finished.',
            commands: [buildCommand('Resume grouped completion',
                buildCompletionGateCommand(repoRoot, cliPrefix, taskId, toRepoDisplayPath(repoRoot, groupedCompletion.preflightPath),
                    taskModePath, rulePackCommandPath))]
        } : resolveTerminalGroupedFollowUpRoute(publicationPending, () =>
            resolveGroupedFollowUpMaterializationRoute({ repoRoot, reviewsRoot, taskId, cliPrefix,
                reviewStates: reviewStates.map(state => summary.review_coverage_summary?.pending_grouped_follow_up_lanes?.includes(state.reviewType)
                    ? { ...state, reviewFindingsFollowUpSatisfied: false } : state) }, true)
        );
        if (!completedCloseoutDecisionRoute) {
            const groupedCloseoutPending = !queueDone && (publicationPending || groupedCompletion);
            const repairInterruptedGroupedCloseout = queueDone && groupedCompletion?.authorized && !postDoneDrift.blocked
                && summary.status === 'INCOMPLETE' && summary.point_in_time_snapshot.owner_alive === false
                && summary.point_in_time_snapshot.stale_reason === 'owner_dead';
            const taskAuditCommand = `${cliPrefix} gate task-audit-summary --task-id "${taskId}" --repo-root "."`;
            const finalReport = groupedCloseoutPending || repairInterruptedGroupedCloseout ? null
                : readReadyFinalReportSummary(repoRoot, reviewsRoot, taskId, summary, eventsRoot, groupedCompletion?.eventSha256,
                    postDoneDrift.blocked);
            completedCloseoutDecisionRoute = groupedCloseoutPending && summary.status !== 'PASS'
                ? resolveGroupedFollowUpAuditBlockedRoute(summary.final_report_contract.blocker) : repairInterruptedGroupedCloseout ? {
                status: 'READY', nextGate: 'task-audit-summary', title: 'Resume the interrupted grouped final audit.',
                reason: 'The grouped final audit was interrupted. Rerun task-audit-summary to verify the committed report and reconcile the task ledger.',
                commands: [buildCommand('Resume grouped final audit', taskAuditCommand)]
            } : resolveCompletedCloseoutDecisionRoute({
                completionGatePassed: true,
                latestCompletionCurrent: true,
                postDoneDriftBlocked: postDoneDrift.blocked,
                postDoneDriftReason: postDoneDrift.reason,
                finalReportContractReady: summary.final_report_contract.status === 'READY',
                finalReportContractBlocker: summary.final_report_contract.blocker || '',
                finalReport,
                taskAuditCommand,
                missingArtifacts: buildFinalCloseoutMissingArtifacts(repoRoot, reviewsRoot, taskId, {
                    finalCloseoutJsonPath: readinessArtifacts.paths.finalCloseoutJsonPath,
                    finalCloseoutMarkdownPath: readinessArtifacts.paths.finalCloseoutMarkdownPath
                })
            });
        }
    }
    const completedCloseoutDecision = selectProjectedDecisionRoute(
        'completed-closeout',
        completedCloseoutDecisionRoute?.nextGate === 'record-no-op' ? 'audited-no-op' : 'normal',
        completedCloseoutDecisionRoute
    );
    if (completedCloseoutDecision) {
        return buildDecisionRouteResult(completedCloseoutDecision);
    }

    // Startup diagnostics cannot use workspace facts. Resolve their authenticated prerequisite before Git scope reads.
    if (pendingStartupDiagnostic && startupDiagnostic) {
        const startup = startupDiagnostic;
        if (!startup.ready && (startup.nextGate === 'handshake-diagnostics' || startup.nextGate === 'shell-smoke-preflight')
            && !readAttachedTaskPlanIntegrityFailure(repoRoot, taskId, taskMode)
            && !findUnapprovedActiveImplementationOwners(repoRoot, taskId, taskEntries).length) {
            return buildDecisionRouteResult({ status: 'BLOCKED', nextGate: startup.nextGate,
                title: startup.title, reason: startup.reason, commands: [buildCommand('Run required startup diagnostic',
                    startup.nextGate === 'handshake-diagnostics' ? handshakeDiagnosticsCommand : shellSmokePreflightCommand)] });
        }
    }
    const docImpactPath = readinessArtifacts.paths.docImpactPath;
    const closeoutTimelineSnapshot = readNextStepCloseoutTimelineSnapshot(eventsRoot, taskId);
    const readWorkspaceReadiness: ReturnType<typeof createPreflightWorkspaceReadinessReader> = preflight
        ? createPreflightWorkspaceReadinessReader(repoRoot, preflight, {
            docImpactPath,
            plannedChangedFiles: getTaskModePlannedChangedFiles(taskMode),
            dirtyWorkspaceBaselineChangedFiles: getTaskModeDirtyWorkspaceBaselineChangedFiles(repoRoot, taskMode),
            dirtyWorkspaceBaselineFileHashes: getTaskModeDirtyWorkspaceBaselineFileHashes(repoRoot, taskMode),
            workspaceSnapshotRequest
        })
        : () => ({ ready: false, reason: 'No current preflight exists.' });
    let preflightWorkspaceReadiness: ReturnType<typeof readWorkspaceReadiness>;
    let strictPreGuardWorkspaceReadiness: ReturnType<typeof readWorkspaceReadiness>;
    try {
        preflightWorkspaceReadiness = readWorkspaceReadiness();
        strictPreGuardWorkspaceReadiness = readWorkspaceReadiness({ allowDocsOnlyDelta: false });
    } catch (error) {
        return buildDecisionRouteResult(resolveWorkspaceAuthorityRejection(error));
    }
    // Classification itself needs this authority, even when there is no successful preflight yet.
    let testFirstReadmission: string | null = null;
    if (isTaskQueueActiveStatus(taskEntry?.status ?? null)) {
        try {
            const hasValidationContract = workflowConfigRecord?.project_validation !== undefined;
            if (preflight && (hasValidationContract || preflight.project_validation !== undefined)
                && hasTestFirstExpectedRedDeclaration(taskEntry)) {
                testFirstReadmission = readTestFirstAuthorityRefresh({
                    repoRoot, taskId, timeline: closeoutTimelineSnapshot, preflight, preflightPath, preflightSha256,
                    timelineAuthenticated: summary.integrity_status === 'PASS' || summary.integrity_status === 'PASS_WITH_LEGACY_PREFIX',
                    workspaceSnapshotRequest
                });
            } else if (hasValidationContract) {
                readProjectValidationAuthority(repoRoot);
            }
        } catch (error) {
            return buildDecisionRouteResult(resolveWorkspaceAuthorityRejection(error));
        }
    }
    const zeroDiffProfileGuardrails = isPlainRecord(preflight?.profile_guardrails) ? preflight.profile_guardrails : {};
    const zeroDiffReviewSnapshot = isPlainRecord(preflight?.effective_review_snapshot) ? preflight.effective_review_snapshot : {};
    const zeroDiffReviewInputs = isPlainRecord(zeroDiffReviewSnapshot.inputs) ? zeroDiffReviewSnapshot.inputs : {};
    const zeroDiffAuditPolicyCurrent = zeroDiffProfileGuardrails.zero_diff_no_reviewable_scope === true
        && zeroDiffReviewInputs.zero_diff_baseline_only === true;
    if (preflight && isPlainRecord(preflight.triggers)
        && preflight.triggers.zero_diff_review_policy_refresh_allowed === true
        && !zeroDiffAuditPolicyCurrent
        && hasAuthenticatedZeroDiffAuditScope(repoRoot, preflight, workspaceSnapshotRequest)) {
        const refreshCommand = buildClassifyChangeCommand({
            rulePackCommandPath,
            repoRoot, cliPrefix, taskId, taskMode, taskModePath, preflightCommandPath,
            includePlannedScope: false, changedFiles: [], taskIntent: restartTaskIntent
        }).replace(' gate classify-change ', ' gate classify-change --use-staged ');
        return buildDecisionRouteResult({
            status: 'BLOCKED', nextGate: 'classify-change',
            title: 'Refresh authenticated zero-diff audit policy.',
            reason: 'Current native ALREADY_DONE evidence proves an empty child audit beside unchanged parent work. Refresh the staged preflight policy, then bind a new native no-op to its hash before closeout.',
            commands: [{ label: 'Refresh staged audit policy', command: refreshCommand }]
        });
    }
    // The project-memory status completion checks doc-impact claims against; read only when closeout needs it.
    const readRecordedProjectMemoryStatus = (): string | null => {
        const evidence = readProjectMemoryEvidence();
        return evidence.required && evidence.evidence_status === 'CURRENT' ? evidence.status : null;
    };
    const readDocImpactEvidenceConflicts = (): string[] => (
        readDocImpactProjectMemoryClaimConflicts(docImpactPath, readRecordedProjectMemoryStatus())
    );
    const staleCompletionFailureDocCloseoutAllowance =
        buildStaleCompletionFailureDocCloseoutAllowance(
            repoRoot,
            eventsRoot,
            taskId,
            preflightPath,
            preflightSha256,
            preflightWorkspaceReadiness,
            docImpactPath,
            closeoutTimelineSnapshot,
            readDocImpactEvidenceConflicts
        );
    const preflightCycleReadiness = readPreflightCycleReadiness(
        eventsRoot,
        taskId,
        {
            ...staleCompletionFailureDocCloseoutAllowance,
            timelineSnapshot: closeoutTimelineSnapshot
        }
    );
    const failedReviewStateFromLaunchPlan = reviewLaunchPlan.next_review_type
        ? reviewStates.find((candidate) => (
            candidate.reviewType === reviewLaunchPlan.next_review_type && candidate.failed
        ))
        : undefined;
    const currentFailedReviewStateForPreflight = failedReviewStateFromLaunchPlan
        ?? resolveAuthenticatedFixNowRemediationState(reviewStates, reviewLaunchPlan.next_review_type)
        ?? undefined;
    // A fix_now failure whose context was rebuilt on unchanged code keeps owning the remediation; the timeline,
    // not the rebuilt context, authenticates it (see resolveRebuiltContextFixNowRemediationState).
    const rebuiltContextFixNowState = !currentFailedReviewStateForPreflight && preflight && preflightSha256
        ? resolveRebuiltContextFixNowRemediationState({
            repoRoot, taskId, preflightSha256, reviewStates, preferredReviewType: reviewLaunchPlan.next_review_type
        }) ?? undefined
        : undefined;
    // A fix that continues after restart-review-cycle refreshed the preflight for its failed lane, before that lane
    // was reviewed again, is still that failure's remediation (see resolveOpenRemediationFixNowState). Only a stale
    // workspace asks for it: with the fix unchanged since the restart, the ordinary re-review route stays.
    const openRemediationFixNowState = !currentFailedReviewStateForPreflight && !rebuiltContextFixNowState
        && preflight && preflightSha256 && !strictPreGuardWorkspaceReadiness.ready
        ? resolveOpenRemediationFixNowState({
            repoRoot, taskId, preflightSha256, reviewStates, preferredReviewType: reviewLaunchPlan.next_review_type
        }) ?? undefined
        : undefined;
    const failedCurrentReviewStateForPreflight = currentFailedReviewStateForPreflight ?? rebuiltContextFixNowState
        ?? openRemediationFixNowState;
    const failedReviewWorkspacePolicy = {
        failedReviewType: failedCurrentReviewStateForPreflight?.reviewType,
        failedReviewVerdict: failedCurrentReviewStateForPreflight?.verdictToken || failedCurrentReviewStateForPreflight?.failToken
    };
    let effectivePreflightWorkspaceReadiness = preflightWorkspaceReadiness;
    let effectiveStrictPreGuardWorkspaceReadiness = strictPreGuardWorkspaceReadiness;
    if (preflight && failedCurrentReviewStateForPreflight) {
        try {
            effectivePreflightWorkspaceReadiness = readWorkspaceReadiness(failedReviewWorkspacePolicy);
            effectiveStrictPreGuardWorkspaceReadiness = readWorkspaceReadiness({ ...failedReviewWorkspacePolicy, allowDocsOnlyDelta: false });
        } catch (error) {
            return buildDecisionRouteResult(resolveWorkspaceAuthorityRejection(error));
        }
    }

    // Declared roles refresh the diagnostic prefix too, even when workspace bytes have not changed.
    const declaredTestRoleRefreshReason = (() => {
        if (!preflight || (readinessArtifacts.fullSuiteValidation && fullSuiteProcessViolations.length)
            || taskFullSuite.selection.status !== 'current' || !taskFullSuite.selection.plan) return null;
        const preflightSnapshot = isPlainRecord(preflight.profile_policy_snapshot) ? preflight.profile_policy_snapshot : {};
        const snapshot = isPlainRecord(preflightSnapshot.review_trigger_policy) ? preflightSnapshot
            : isPlainRecord(taskMode?.profile_policy_snapshot) ? taskMode.profile_policy_snapshot : {};
        if (!isPlainRecord(snapshot.review_trigger_policy)) return null;
        const policy = snapshot.review_trigger_policy;
        const patterns = Array.isArray(policy.test_path_regexes) ? policy.test_path_regexes.map(String) : [];
        const declared = Array.isArray(preflight.declared_test_paths) ? preflight.declared_test_paths.map(String) : [];
        const isClassifiedTest = createTaskTestScopeMatcher(patterns, normalizeFileRoleBindings(policy.file_roles), declared);
        const changed = new Set(Array.isArray(preflight.changed_files) ? preflight.changed_files.map(String) : []);
        if (taskValidationRequiresSemanticReview(taskFullSuite.selection.plan, [...changed], patterns)
            && !(isPlainRecord(preflight.required_reviews) && preflight.required_reviews.test === true))
            return 'The task validation mapping requires mandatory test review. Refresh classification to include the test lane.';
        return taskFullSuite.selection.plan.targets.some(target => changed.has(target.path) && !isClassifiedTest(target.path))
            ? 'The task declares test sources that the current preflight has not classified as tests. Refresh classification so review lanes and source domains use these task-local roles.' : null;
    })();
    const pendingPreflightRefresh = !declaredTestRoleRefreshReason && (reviewGateAlreadyPassed
        ? effectivePreflightWorkspaceReadiness
        : effectiveStrictPreGuardWorkspaceReadiness).ready ? null : readPendingPreflightRefresh(eventsRoot, taskId);
    // A parseable preflight can still have been replaced, even if its scope fields remain current.
    // This is only a fast hint; readLostPreflightSnapshot authenticates the event and retained bytes.
    const classifiedPreflightEvent = findLatestTimelineEvent(closeoutTimelineSnapshot.events, 'PREFLIGHT_CLASSIFIED');
    const classifiedHash = classifiedPreflightEvent?.details?.output_sha256;
    const compileEvent = classifiedHash ? null : findLatestTimelineEvent(closeoutTimelineSnapshot.events, 'COMPILE_GATE_PASSED');
    const compileHash = compileEvent && classifiedPreflightEvent && compileEvent.sequence > classifiedPreflightEvent.sequence
        && normalizePath(compileEvent.details?.preflight_path) === normalizePath(preflightPath)
        ? compileEvent.details?.preflight_hash_sha256 : null;
    const classifiedPreflightSha256 = classifiedHash || compileHash;
    const preflightBytesChanged = typeof classifiedPreflightSha256 === 'string'
        && /^[a-f0-9]{64}$/u.test(classifiedPreflightSha256)
        && classifiedPreflightSha256 !== preflightSha256;
    const lostPreflight = isGatePassed(summary, 'classify-change')
        && isTaskQueueActiveStatus(taskEntry?.status ?? null)
        && (!preflight || !effectiveStrictPreGuardWorkspaceReadiness.ready || preflightBytesChanged)
        ? readLostPreflightSnapshot(repoRoot, taskId, preflightPath) : null;
    // A lost or stale preflight must use the authenticated snapshot's classified intent, not the task title
    // or the bytes of the untrusted replacement, so an unchanged classification can be restored exactly.
    const classifyTaskIntent = lostPreflight
        ? resolveRestartTaskIntent({ repoRoot, taskId, preflight: lostPreflight.payload, taskMode }) || restartTaskIntent
        : restartTaskIntent;
    const taskEntryRulePackCommand = buildTaskEntryRulePackCommand(repoRoot, cliPrefix, taskId, taskMode, taskModePath, rulePackCommandPath);
    const startupCycleReadiness = !lostPreflight && pendingPreflightRefresh?.nextGate === 'load-rule-pack' ? {
        ready: false,
        nextGate: 'load-rule-pack' as const,
        title: 'Refresh TASK_ENTRY rules before the implementation diagnostic prefix.',
        reason: pendingPreflightRefresh.reason
    } : readStartupCycleReadiness(repoRoot, eventsRoot, taskId, taskModePath, {
        staleClassifiedPreflight: !!preflight && !lostPreflight && !preflightCycleReadiness.ready,
        enforceLateRulePackAfterReviewPhase:
            !lostPreflight && (!preflight || !preflightCycleReadiness.ready || !effectivePreflightWorkspaceReadiness.ready)
    });
    const unapprovedActiveTaskOwners = findUnapprovedActiveImplementationOwners(repoRoot, taskId, taskEntries);
    let freshEntrySelfGuard: boolean | undefined;
    let startupRoute = resolveStartupDecisionRoute({
        enterTaskModePassed: !!taskMode && isGatePassed(summary, 'enter-task-mode'),
        unapprovedActiveTaskOwners,
        freshEntryManifest: () => {
            freshEntrySelfGuard ??= isGardaSelfGuardDenyAgentEntry(repoRoot);
            const manifest = resolveProtectedManifestEntry({ repoRoot, orchestratorWork: false,
                selfGuard: freshEntrySelfGuard, verifyTree: false,
                observedWorkflowConfig: () => {
                    const file = resolveWorkflowConfigPath(repoRoot);
                    return { file: normalizePath(path.relative(repoRoot, file)), sha256: workflowConfigRecord ? fileSha256(file) : null };
                },
                matchesWorkflowConfigCompatibilityBaseline: (file, sha256) =>
                    getWorkflowConfigPreTaskBaselineState(repoRoot, { [file]: sha256 }).compatibility_baseline_files.includes(file)
            });
            if (manifest?.kind !== 'maintenance') return null;
            const inspect = `${cliPrefix} repair inspect --target-root "."`;
            const repair = `${cliPrefix} repair protected-manifest --target-root "." --confirm`;
            return {
                status: 'BLOCKED', nextGate: 'operator-maintenance',
                title: 'Inspect protected Garda control-plane evidence before task entry.',
                reason: (manifest.invalid ? 'The trusted protected control-plane manifest is invalid. '
                    : `Protected workflow configuration differs from the trusted manifest: ${manifest.changedFiles.join(', ')}. `)
                    + `After inspection and verification, the operator can run ${repair}. Then rerun ${navigatorCommand}.`,
                commands: [{ ...buildCommand('Inspect the Garda installation', inspect), execution_boundary: 'operator' }]
            };
        },
        protectedManifestRecovery: readTaskModeProtectedManifestRecoveryRoute(repoRoot, eventsRoot, taskId, cliPrefix),
        failedPublicationRecovery: readFailedTaskModePublicationRecoveryRoute(repoRoot, eventsRoot, taskId, cliPrefix, reviewsRoot, taskModePath),
        lostTaskModePolicyRecovery: () => readLostTaskModePolicyRecoveryRoute(repoRoot, eventsRoot, taskId, cliPrefix, reviewsRoot, taskModePath),
        defaultExecutionProvider,
        ambiguousExecutionProviders: executionProviderDetection.source === 'ambiguous'
            ? executionProviderDetection.candidates
            : [],
        enterTaskModeCommand: buildEnterTaskModeCommand(
            repoRoot, cliPrefix, taskId, taskEntry, defaultExecutionProvider, taskMode, unapprovedActiveTaskOwners
        ),
        freshEntryProtectedPlan: () => {
            if (taskMode) return null;
            let scope: ReturnType<typeof readFreshEntryFollowUpScopeProtection>;
            try {
                scope = readFreshEntryFollowUpScopeProtection(repoRoot, taskEntry);
            } catch {
                // The pre-implementation route still refuses an unreadable follow-up.
                return null;
            }
            if (!scope) return null;
            freshEntrySelfGuard ??= isGardaSelfGuardDenyAgentEntry(repoRoot);
            if (freshEntrySelfGuard) {
                return { ...scope, command: `${cliPrefix} repair inspect --target-root "."`,
                    selfGuardGuidance: formatInstalledBundleMaintenanceGuidance(cliPrefix, taskId) };
            }
            return { ...scope, command: buildEnterTaskModeCommand(repoRoot, cliPrefix, taskId, taskEntry,
                defaultExecutionProvider, null, unapprovedActiveTaskOwners, undefined, scope) };
        },
        startupCycleReadiness,
        loadRulePackPassed: isGatePassed(summary, 'load-rule-pack'),
        rulePackStage: resolveRulePackStage(rulePack),
        preflightExists: Boolean(preflight || lostPreflight),
        taskEntryRulePackCommand,
        handshakeDiagnosticsPassed: isGatePassed(summary, 'handshake-diagnostics'),
        handshakeDiagnosticsCommand,
        shellSmokePreflightPassed: isGatePassed(summary, 'shell-smoke-preflight'),
        shellSmokePreflightCommand,
        coherentCycleRestartCommand: () => startupEvidenceRestartCommand(reviewGateAlreadyPassed && !preflightWorkspaceReadiness.ready),
        pendingPolicyReview: () => {
            if (!preflight || lostPreflight || !preflightCycleReadiness.ready || !effectiveStrictPreGuardWorkspaceReadiness.ready
                || reviewGateAlreadyPassed || !isTaskQueueActiveStatus(taskEntry?.status ?? null)
                || !isPlainRecord(taskMode?.profile_policy_snapshot)) return null;
            const candidates = reviewStates.filter(state => state.contextCurrent && !state.reviewFindingsValidationRejected);
            if (!candidates.length) return null;
            const pending = candidates
                .map(state => ({ state, launch: getCurrentReviewerLaunchArtifactEvidenceForInvocation(repoRoot, eventsRoot, taskId, state,
                    launch => completedLaunchHasRecordedResult({ eventsRoot, taskId, reviewType: state.reviewType, launch })) }))
                .filter(({ state, launch }) => launch.path && launch.reviewerIdentity && (
                    launch.state === 'delegation_started' || launch.state === 'completion_recovery'
                    || (launch.state === 'launched'
                        && !completedLaunchHasRecordedResult({ eventsRoot, taskId, reviewType: state.reviewType, launch }))
                ));
            if (!pending.length) return null;
            try {
                const proposal = readReviewPolicyAdoption(path.join(repoRoot, resolveBundleNameForTarget(repoRoot)),
                    taskMode.profile_policy_snapshot as unknown as TaskProfilePolicySnapshot);
                if (!proposal.drift || !proposal.snapshot || proposal.unadoptableChanges.length > 0
                    || buildCurrentProtectedScopeTaskModeRestartRoute()) return null;
            } catch { return null; }
            for (const { state, launch } of pending) {
                if (!launch.path || !launch.reviewerIdentity) continue;
                let gate: string;
                let command: string;
                if ((launch.state === 'delegation_started' || launch.state === 'completion_recovery') && launch.launchInputMode) {
                    gate = 'complete-reviewer-launch';
                    command = buildCompleteReviewerLaunchCommand({
                        cliPrefix, taskId, reviewType: state.reviewType, reviewerIdentity: launch.reviewerIdentity,
                        launchArtifactPath: launch.path, launchInputMode: launch.launchInputMode,
                        launchInputArtifactPath: launch.launchInputArtifactPath, launchInputSha256: launch.launchInputSha256,
                        providerInvocationId: launch.providerInvocationId, controllerInvocationId: launch.controllerInvocationId,
                        attestationSource: launch.attestationSource, recordInvocation: true,
                        recoverPublicationSha256: launch.state === 'completion_recovery' ? launch.sha256 : null
                    });
                } else if (launch.state === 'launched'
                    && !completedLaunchHasRecordedResult({ eventsRoot, taskId, reviewType: state.reviewType, launch })) {
                    if (!timelineHasDelegatedReviewInvocationForCurrentContext(repoRoot, eventsRoot, taskId, state)) {
                        gate = 'record-review-invocation';
                        command = buildRecordReviewerInvocationCommand(repoRoot, cliPrefix, taskId, state.reviewType,
                            launch.reviewerIdentity, launch.path, taskModePath);
                    } else {
                        if (!launch.reviewOutputPath || !resolveReviewedTreeUpstreamReadiness({
                            repoRoot, taskId, reviewType: state.reviewType,
                            reviewContextSha256: readReviewArtifactFileSha256(state.contextPath) || '',
                            preflightPath, preflightPayload: preflight, taskModePath
                        }).ready) continue;
                        gate = 'record-review-result';
                        command = buildRecordReviewResultCommand(repoRoot, cliPrefix, taskId, state.reviewType,
                            launch.reviewerIdentity, preflightCommandPath, taskModePath, launch.reviewOutputPath);
                    }
                } else continue;
                if (getReviewLifecycleGuard(repoRoot, taskId, gate, 'review_phase').status !== 'ALLOW'
                    || findRecordedReviewerHandoffInputRefusal({ repoRoot, eventsRoot, taskId, reviewType: state.reviewType,
                        contextPath: state.contextPath, gateName: gate,
                        dependencyOptions: { preflightPath, preflightPayload: preflight, taskModePath } })) continue;
                try {
                    const reviewContext = readReviewArtifactJsonFile(state.contextPath) as Record<string, unknown>;
                    assertReviewTreeStateFresh({ repoRoot, reviewContext, contextPath: state.contextPath, gateName: gate });
                } catch { continue; }
                const finish = {
                    title: `Finish the started '${state.reviewType}' review.`,
                    reason: 'Review policy inputs changed while this reviewer was already working. Finish and record the '
                        + 'authenticated result against its unchanged frozen context before asking the operator about adoption. '
                        + 'After the result is recorded, the policy change still requires approval or reversion.',
                    commands: [{ label: 'Finish the started review', command }]
                };
                // Literal gates keep the route visible to the navigator's source route inventory.
                if (gate === 'complete-reviewer-launch') return { status: 'BLOCKED', nextGate: 'complete-reviewer-launch', ...finish };
                if (gate === 'record-review-invocation') return { status: 'BLOCKED', nextGate: 'record-review-invocation', ...finish };
                return { status: 'BLOCKED', nextGate: 'record-review-result', ...finish };
            }
            return null;
        },
        profilePolicyAdoption: readProfilePolicyAdoptionRoute(repoRoot, taskMode, rulePack, closeoutTimelineSnapshot.events,
            (policyDigest) => buildReviewPolicyAdoptionCommand(
                repoRoot, cliPrefix, taskId, taskEntry, defaultExecutionProvider, taskMode, policyDigest
            ), taskRequiredReviewFrozenConflict),
        taskResetPreviewCommand: `${cliPrefix} gate task-reset --task-id ${quoteCommandValue(taskId)} --reopen --dry-run --repo-root "."`
    });
    if (!startupRoute) {
        const attachedPlanFailure = readAttachedTaskPlanIntegrityFailure(repoRoot, taskId, taskMode);
        if (attachedPlanFailure) {
            startupRoute = {
                status: 'BLOCKED',
                nextGate: 'task-plan-integrity',
                title: 'Restore the frozen attached JSON task plan before continuing.',
                reason: attachedPlanFailure,
                commands: []
            };
        }
    }
    // Fresh entry names no planned files here, so the protected-scope requirement is stated before the call.
    if (startupRoute?.nextGate === 'enter-task-mode' && !taskMode
        && !(freshEntrySelfGuard ?? isGardaSelfGuardDenyAgentEntry(repoRoot))) {
        startupRoute = withProtectedEntryScopeHint(repoRoot, startupRoute);
    }
    const startupDecision = selectProjectedDecisionRoute('startup', 'normal', startupRoute);
    if (startupDecision) {
        return buildDecisionRouteResult(startupDecision);
    }

    const classifyChangePassed = isGatePassed(summary, 'classify-change');
    // A failed classification can leave the superseded artifact on disk.
    const currentPreflight = classifyChangePassed && !lostPreflight ? preflight : null;
    const strictDecompositionRequirement = buildStrictDecompositionDecisionRequirement({
        taskId,
        taskEntry,
        taskMode,
        preflight: currentPreflight,
        profileSummary,
        requiredReviewTypes
    });
    let strictDecompositionGuardRead: ReturnType<typeof readReviewCycleGuardEvaluation> | null = null;
    const buildStrictDecompositionContinuationBlock = (): NextStepDecisionRoutePayload | null => {
        const strictRoute = resolveStrictDecompositionContinuationRoute({
            repoRoot,
            eventsRoot,
            taskEntries,
            taskId,
            cliPrefix,
            requirement: strictDecompositionRequirement,
            requiredReviewTypes,
            baseMissingArtifacts: resultBase.missingArtifacts,
            basePresentArtifacts: coreArtifacts.present,
            effects,
            preflight: currentPreflight,
            preflightPath,
            readFailedReviews: () => toStrictDecompositionFailedReviewState(strictDecompositionGuardRead),
            buildWipPreflightRefresh: (outputPath) => buildClassifyChangeCommand({
                repoRoot, cliPrefix, taskId, taskMode, taskModePath, rulePackCommandPath, taskIntent: classifyTaskIntent,
                preflightCommandPath: outputPath, includePlannedScope: false,
                changedFiles: readNoPreflightCurrentSnapshot()?.changed_files
            })
        });
        const strictDecompositionEffectRoute = buildPendingNextStepEffectRoute({
            customPreflightFlag,
            effects,
            repoRoot,
            eventsRoot,
            reviewsRoot,
            taskId,
            cliPrefix
        });
        if (strictDecompositionEffectRoute) {
            return strictDecompositionEffectRoute;
        }
        if (!strictRoute) {
            return null;
        }
        return {
            status: strictRoute.status,
            nextGate: strictRoute.nextGate,
            title: strictRoute.title,
            reason: strictRoute.reason,
            commands: strictRoute.commands,
            missingArtifacts: strictRoute.missingArtifacts ?? resultBase.missingArtifacts,
            presentArtifacts: strictRoute.presentArtifacts ?? coreArtifacts.present,
            finalReport: strictRoute.finalReport
        };
    };

    // Native WIP suspension necessarily makes the old parent scope stale. An
    // authenticated split decision owns continuation, including any refresh needed for its capture.
    const retainedSplit = getStrictDecompositionDecisionEvidence(repoRoot, taskId, '',
        strictDecompositionRequirement.taskSummary, strictDecompositionRequirement.taskProfile, strictDecompositionRequirement.splitTaskSummary);
    if (retainedSplit.evidence_status === 'PASS' && retainedSplit.decision === 'split-required') {
        const splitRoute = buildStrictDecompositionContinuationBlock();
        if (splitRoute) return buildDecisionRouteResult(splitRoute);
    }

    // An omitted-lane refresh waits for policy adoption and current startup evidence, using the ordered classify
    // checkpoint. Otherwise classify-change refuses the frozen capability or the partial startup cycle.
    const classifyDecisionRoute = taskRequiredReviewSelectionStale ? taskMetadataValidationRoute : resolveClassifyDecisionRoute({
        preflightExists: Boolean(preflight) && !lostPreflight,
        classifyChangePassed,
        readFailedGateRecovery: () => readFailedGateRecovery(
            repoRoot,
            eventsRoot,
            taskId,
            cliPrefix,
            taskMode,
            taskModePath,
            preflightCommandPath,
            taskEntry,
            rulePackCommandPath
        ),
        resolveStrictDecompositionRoute: buildStrictDecompositionContinuationBlock,
        resolveProtectedScopeRoute: buildCurrentProtectedScopeTaskModeRestartRoute,
        buildClassifyCommand: () => {
            const retainedChangedFiles = lostPreflight?.payload.detection_source === 'explicit_changed_files'
                && Array.isArray(lostPreflight.payload.authorized_files)
                ? lostPreflight.payload.authorized_files.filter((entry): entry is string => typeof entry === 'string')
                : lostPreflight?.payload.detection_source === 'explicit_changed_files'
                    && Array.isArray(lostPreflight.payload.changed_files)
                    ? lostPreflight.payload.changed_files.filter((entry): entry is string => typeof entry === 'string')
                    : undefined;
            const filteredNoPreflightChangedFiles = retainedChangedFiles ?? getFilteredNoPreflightClassifyChangedFiles(
                repoRoot, taskMode, readNoPreflightCurrentSnapshot()
            );
            return buildAuthenticatedScopeClassifyChangeCommand({
                repoRoot,
                cliPrefix,
                taskId,
                taskMode,
                taskModePath,
                preflightCommandPath,
                rulePackCommandPath,
                includePlannedScope: !filteredNoPreflightChangedFiles,
                changedFiles: filteredNoPreflightChangedFiles,
                taskIntent: classifyTaskIntent,
                taskQueueEntries: taskEntries
            });
        }
    });
    const classifyDecision = selectProjectedDecisionRoute('classify', 'normal', classifyDecisionRoute);
    if (classifyDecision) {
        return buildDecisionRouteResult(classifyDecision);
    }

    // Formatting a recovery command may query the Git index. Defer it until the route needs it.
    const buildPreflightRefreshCommand = () => buildAuthenticatedScopeClassifyChangeCommand({
        rulePackCommandPath,
        repoRoot,
        cliPrefix,
        taskId,
        taskMode,
        taskModePath,
        preflightCommandPath,
        includePlannedScope: false,
        taskIntent: classifyTaskIntent,
        taskQueueEntries: taskEntries,
        changedFiles: getPreflightRefreshCommandChangedFiles({
            repoRoot,
            taskMode,
            preflight,
            fallbackChangedFiles: getPreflightRefreshChangedFiles(repoRoot, taskMode, preflight),
            workspaceSnapshotRequest
        })
    });
    if (declaredTestRoleRefreshReason) {
        const gate = pendingPreflightRefresh?.nextGate ?? 'classify-change';
        const command = gate === 'restart-coherent-cycle' ? startupEvidenceRestartCommand()
            : gate === 'load-rule-pack' ? taskEntryRulePackCommand
            : gate === 'handshake-diagnostics' ? handshakeDiagnosticsCommand
            : gate === 'shell-smoke-preflight' ? shellSmokePreflightCommand : buildPreflightRefreshCommand();
        return buildDecisionRouteResult({ status: 'BLOCKED', nextGate: gate,
            title: 'Bind declared task test roles to the preflight.', reason: declaredTestRoleRefreshReason,
            commands: [buildCommand('Refresh the declared task test roles with the ordered diagnostic prefix', command)] });
    }
    const mandatoryOptionalSkillRemediation = getMandatoryOptionalSkillRemediationCommand(
        optionalSkillSelectionSummary,
        cliPrefix,
        taskEntry?.title || taskId,
        {
            repoRoot,
            get reclassifyCommand() { return buildPreflightRefreshCommand(); }
        }
    );
    const optionalSkillSelectionDecisionRoute = resolveOptionalSkillSelectionDecisionRoute({
        optionalSkillSelection: optionalSkillSelectionSummary,
        mandatoryRemediation: mandatoryOptionalSkillRemediation,
        mandatoryPolicyMode: isMandatoryOptionalSkillSelectionPolicyMode(optionalSkillSelectionSummary?.policy_mode),
        get refreshCommand() { return buildPreflightRefreshCommand(); },
        timelineIntegrityCommand:
            `${cliPrefix} gate task-events-summary --task-id ${quoteCommandValue(taskId)} --as-json --repo-root "."`
    });
    const optionalSkillSelectionDecision = selectProjectedDecisionRoute(
        'optional-skill-selection',
        'normal',
        optionalSkillSelectionDecisionRoute
    );
    if (optionalSkillSelectionDecision) {
        return buildDecisionRouteResult(optionalSkillSelectionDecision);
    }

    const coherentCycleReadiness = readCoherentCycleReadiness(
        repoRoot,
        eventsRoot,
        reviewsRoot,
        taskId,
        preflightPath,
        taskModePath,
        restartTaskIntent
    );
    const postPreflightRulePackReadiness = readPostPreflightRulePackReadiness(
        repoRoot,
        taskId,
        preflightPath,
        rulePackPath,
        taskModePath
    );
    const failedReviewRemediationExpandedNonTestFiles = failedCurrentReviewStateForPreflight
        ? getExpandedNonTestReviewRemediationFiles({
            repoRoot,
            taskId,
            preflight,
            currentChangedFiles: (reviewGateAlreadyPassed
                ? effectivePreflightWorkspaceReadiness.currentChangedFiles
                : effectiveStrictPreGuardWorkspaceReadiness.currentChangedFiles),
            taskMode
        })
        : [];
    const failedReviewIgnoredRemediationChangedFiles = failedCurrentReviewStateForPreflight
        ? resolveIgnoredRemediationCommandChangedFiles({
            repoRoot,
            taskId,
            reviewArtifactPaths: [failedCurrentReviewStateForPreflight.artifactPath],
            taskMode
        })
        : [];
    const pendingOptionalSkillActivation = getPendingOptionalSkillActivationCommand(optionalSkillSelectionSummary);
    const currentProtectedScopeRoute = buildCurrentProtectedScopeTaskModeRestartRoute();
    const currentProtectedScopeDecision = selectProjectedDecisionRoute(
        'protected-scope',
        'normal',
        currentProtectedScopeRoute
    );
    if (currentProtectedScopeDecision) {
        return buildDecisionRouteResult(currentProtectedScopeDecision);
    }

    const preGuardWorkspaceReadiness = reviewGateAlreadyPassed
        ? effectivePreflightWorkspaceReadiness
        : effectiveStrictPreGuardWorkspaceReadiness;
    const postReviewSourceMutationGuard = evaluatePostReviewSourceMutationGuard({
        repoRoot,
        preflight,
        workspaceReadiness: preGuardWorkspaceReadiness,
        reviewStates,
        authorizedImplementationTransition: Boolean(
            (failedCurrentReviewStateForPreflight
                && hasAuthenticatedFixNowDisposition(failedCurrentReviewStateForPreflight))
            || rebuiltContextFixNowState
            || openRemediationFixNowState
        )
    });

    const writeAfterReviewGate = Boolean(reviewGateAlreadyPassed && preflight && !preGuardWorkspaceReadiness.ready
        && !failedCurrentReviewStateForPreflight);
    // A change while this cycle's reviews are under way follows the review rules (next-step-scope-change-after-review.ts).
    // Without a finished review to record or a passed review baseline, the coherent restart below stays the route.
    const findFinishedReviewToRecord = (excludeReviewType?: string): { reviewType: string; command: string } | null => {
        if (!preflight) return null;
        for (const finishedReviewType of requiredReviewTypes) {
            if (finishedReviewType === excludeReviewType) continue;
            const finishedState = reviewStates.find((candidate) => candidate.reviewType === finishedReviewType);
            if (!finishedState?.contextExists || !finishedState.contextCurrent
                || finishedState.reviewFindingsValidationRejected
                || !timelineHasDelegatedReviewInvocationForCurrentContext(repoRoot, eventsRoot, taskId, finishedState)
                || reviewStateHasCurrentRecordedEvidence(repoRoot, eventsRoot, taskId, finishedState)) {
                continue;
            }
            const launch = getCurrentReviewerLaunchArtifactEvidenceForInvocation(repoRoot, eventsRoot, taskId, finishedState);
            if (completedLaunchHasRecordedResult({ eventsRoot, taskId, reviewType: finishedReviewType, launch })) continue;
            const retainedOutputMtime = launch.state === 'launched' && launch.reviewOutputPath
                && launch.reviewOutputSha256 && launch.reviewOutputSourceMtimeMs != null
                && hasReviewerOutputCopy({ repoRoot, taskId, reviewType: finishedReviewType,
                    outputPath: launch.reviewOutputPath, sha256: launch.reviewOutputSha256 })
                ? launch.reviewOutputSourceMtimeMs : null;
            // record-review-result accepts the result's upstream reviews under this same condition; when it does not
            // hold, the finished review is not recorded and the restart below repeats it in FULL (fail closed).
            if (launch.state === 'launched' && launch.reviewOutputPath && (fs.existsSync(launch.reviewOutputPath) || retainedOutputMtime != null)
                && reviewerFinishedBeforeWorkspaceChange({ repoRoot, reviewOutputPath: launch.reviewOutputPath,
                    reviewContext: finishedState.contextPath, authenticatedOutputMtimeMs: retainedOutputMtime })
                && resolveReviewedTreeUpstreamReadiness({
                    repoRoot, taskId, reviewType: finishedReviewType,
                    reviewContextSha256: readReviewArtifactFileSha256(finishedState.contextPath) || '',
                    preflightPath, preflightPayload: preflight as Record<string, unknown>, taskModePath
                }).ready) {
                const identity = resolveDelegatedReviewerIdentityBinding({
                    contextReviewerIdentity: finishedState.contextReviewerIdentity || '',
                    launchArtifactState: launch.state,
                    launchReviewerIdentity: launch.reviewerIdentity
                });
                return {
                    reviewType: finishedReviewType,
                    command: buildRecordReviewResultCommand(repoRoot, cliPrefix, taskId, finishedReviewType,
                        identity.reviewerIdentity, preflightCommandPath, taskModePath, launch.reviewOutputPath)
                };
            }
        }
        return null;
    };
    const resolveScopeChangeAfterReviewRecovery = (): ScopeChangeAfterReviewRecovery | null => {
        if (failedCurrentReviewStateForPreflight || reviewGateAlreadyPassed || !preflight || preGuardWorkspaceReadiness.ready
            || pendingPreflightRefresh?.nextGate !== 'restart-coherent-cycle'
            || pendingPreflightRefresh.boundaryEventType !== 'REVIEW_PHASE_STARTED'
            || !isTaskQueueActiveStatus(taskEntry?.status ?? null)) {
            return null;
        }
        // A later reviewer can finish while an earlier lane is selected by the launch plan.
        const finished = findFinishedReviewToRecord();
        if (finished) return buildRecordFinishedReviewRecovery(finished);
        const originReviewType = resolvePassedReviewRemediationOrigin({ repoRoot, taskId, requiredReviewTypes, reviewStates });
        if (!originReviewType) {
            return null;
        }
        return buildPassedReviewRemediationRecovery({
            originReviewType,
            passedReviewTypes: requiredReviewTypes.filter((reviewType) => reviewStates.some((state) => (
                state.reviewType === reviewType && state.receiptExists && !state.failed
            ))),
            command: buildPassedOriginRestartCommand(originReviewType, false)
        });
    };
    const buildPassedOriginRestartCommand = (originReviewType: string, reviewRestartApproval: boolean): string => buildRestartReviewCycleCommand(
        repoRoot,
        cliPrefix,
        taskId,
        restartTaskIntent,
        preflightCommandPath,
        taskModePath,
        (getPreflightRefreshCommandChangedFiles({
            repoRoot, preflight, taskMode, workspaceSnapshotRequest,
            fallbackChangedFiles: preGuardWorkspaceReadiness.currentChangedFiles
                ?? getPreflightRefreshChangedFiles(repoRoot, taskMode, preflight)
        }) ?? []).filter((changedFile) => getTaskManualValidationBoundaryFiles(taskId, [changedFile]).length === 0),
        { reviewType: originReviewType, reviewRestartApproval }
    );
    // Operator decision 5: a write after the review gate that the user approves as a new review cycle follows the same
    // rules as a write before it. With a passed review baseline to measure it against, restart-review-cycle keeps the
    // reviews it does not reach; without one the coherent restart repeats every review, as before.
    const writeAfterReviewGateOrigin = writeAfterReviewGate && isTaskQueueActiveStatus(taskEntry?.status ?? null)
        && !isGatePassed(summary, 'completion-gate')
        ? resolvePassedReviewRemediationOrigin({ repoRoot, taskId, requiredReviewTypes, reviewStates })
        : null;
    const scopeCoherentRestartCommand = failedCurrentReviewStateForPreflight || writeAfterReviewGate
        || pendingPreflightRefresh?.nextGate === 'restart-coherent-cycle'
        ? buildCoherentCycleRestartCommand(
            repoRoot, taskId, preflightCommandPath, taskModePath, null, null,
            {
                requiresOperatorConfirmation: Boolean(
                    taskMode?.orchestrator_work === true || taskMode?.workflow_config_work === true
                ),
                // restart-coherent-cycle refuses a write after REVIEW_GATE_PASSED without the user's approval.
                requiresReviewRestartApproval: reviewGateAlreadyPassed && !preGuardWorkspaceReadiness.ready,
                taskIntent: restartTaskIntent,
                changedFiles: getPreflightRefreshCommandChangedFiles({
                    repoRoot, preflight, taskMode,
                    includeFullFailedReviewRemediationScope: Boolean(failedCurrentReviewStateForPreflight),
                    workspaceSnapshotRequest,
                    fallbackChangedFiles: preGuardWorkspaceReadiness.currentChangedFiles
                        ?? getPreflightRefreshChangedFiles(repoRoot, taskMode, preflight)
                })
            }
        )
        : '';
    const scopeChangeAfterReviewRecovery = resolveScopeChangeAfterReviewRecovery();
    const buildWorkspaceRefreshCommand = () => buildAuthenticatedScopeClassifyChangeCommand({
        repoRoot, cliPrefix, taskId, taskMode, taskModePath, preflightCommandPath, rulePackCommandPath,
        includePlannedScope: false, taskQueueEntries: taskEntries, taskIntent: classifyTaskIntent,
        changedFiles: getPreflightRefreshCommandChangedFiles({
            repoRoot, preflight, taskMode,
            includeFullFailedReviewRemediationScope: Boolean(failedCurrentReviewStateForPreflight),
            workspaceSnapshotRequest,
            fallbackChangedFiles: preGuardWorkspaceReadiness.currentChangedFiles
                ?? getPreflightRefreshChangedFiles(repoRoot, taskMode, preflight)
        })
    });
    const workspaceRefreshCommands = {
        'load-rule-pack': taskEntryRulePackCommand,
        'handshake-diagnostics': handshakeDiagnosticsCommand,
        'shell-smoke-preflight': shellSmokePreflightCommand,
        get 'classify-change'() { return buildWorkspaceRefreshCommand(); },
        'restart-coherent-cycle': scopeCoherentRestartCommand
    };
    const preGuardRoute = resolvePreGuardDecisionRoute({
        preflightCycleReadiness,
        testFirstAuthorityRefresh: testFirstReadmission === null ? undefined
            : () => resolveTestFirstAuthorityRoute(testFirstReadmission, buildWorkspaceRefreshCommand()),
        get preflightCycleRefreshCommand() { return buildPreflightRefreshCommand(); },
        protectedControlPlane: {
            touched: preflightTouchesProtectedControlPlane(preflight),
            taskModeHasOrchestratorWork: Boolean(taskMode?.orchestrator_work),
            selfGuardDeny: isGardaSelfGuardDenyAgentEntry(repoRoot),
            selfGuardGuidance: formatInstalledBundleMaintenanceGuidance(cliPrefix, taskId),
            maintenanceInspectionCommand: `${cliPrefix} doctor --target-root "."`,
            orchestratorWorkRestartCommand: buildOrchestratorWorkRestartCommand(repoRoot, cliPrefix, taskId, taskMode)
        },
        postReviewSourceMutationGuard: postReviewSourceMutationGuard.blocked
            ? {
                ...postReviewSourceMutationGuard,
                // The operator routes the guard names: an operator-confirmed criteria change that repeats every
                // review in FULL, or the restored frozen state (the change goes to the follow-up task).
                operatorIntentChangeCommand: buildCoherentCycleRestartCommand(
                    repoRoot, taskId, preflightCommandPath, taskModePath, null, null,
                    {
                        operatorStatedTaskIntentChange: true,
                        // Protected re-entry needs the same fresh operator confirmation the intent change carries.
                        requiresOperatorConfirmation: Boolean(
                            taskMode?.orchestrator_work === true || taskMode?.workflow_config_work === true
                        ),
                        requiresReviewRestartApproval: reviewGateAlreadyPassed && !preGuardWorkspaceReadiness.ready,
                        changedFiles: getPreflightRefreshCommandChangedFiles({
                            repoRoot, preflight, taskMode, workspaceSnapshotRequest,
                            fallbackChangedFiles: preGuardWorkspaceReadiness.currentChangedFiles
                                ?? getPreflightRefreshChangedFiles(repoRoot, taskMode, preflight)
                        })
                    }
                ),
                navigatorCommand
            }
            : postReviewSourceMutationGuard,
        workspaceReadiness: preGuardWorkspaceReadiness,
        expectedRedTestFirst: hasTestFirstExpectedRedDeclaration(taskEntry) ? { title: EXPECTED_RED_TEST_FIRST_TITLE,
            reason: expectedRedTestFirstGuidance(true),
            command: buildExpectedRedTestFirstCommand({ cliPrefix, taskId, preflightCommandPath, rulePackCommandPath }) } : null,
        get workspaceRefreshCommand() { return buildWorkspaceRefreshCommand(); },
        // Only a write without an authenticated remediation transition. Lost evidence with an unchanged
        // workspace keeps its ordinary restart route (decision 2) and needs no user approval.
        writeAfterReviewGate: writeAfterReviewGate
            ? {
                changedFiles: preGuardWorkspaceReadiness.currentChangedFiles ?? [],
                detail: preGuardWorkspaceReadiness.reason.replace(/\s*Refresh classify-change for the current scope first\.\s*$/u, ''),
                // Both carry the user-approval placeholder (requiresReviewRestartApproval / reviewRestartApproval).
                ...(writeAfterReviewGateOrigin
                    ? { approvedRestartGate: 'restart-review-cycle' as const, originReviewType: writeAfterReviewGateOrigin,
                        approvedRestartCommand: buildPassedOriginRestartCommand(writeAfterReviewGateOrigin, true) }
                    : { approvedRestartGate: 'restart-coherent-cycle' as const, approvedRestartCommand: scopeCoherentRestartCommand })
            }
            : null,
        workspaceRefreshRecovery: scopeChangeAfterReviewRecovery ?? (pendingPreflightRefresh ? {
            ...pendingPreflightRefresh,
            get command() { return workspaceRefreshCommands[pendingPreflightRefresh.nextGate]; }
        } : null),
        failedReviewRemediation: failedCurrentReviewStateForPreflight && isTaskQueueActiveStatus(taskEntry?.status ?? null)
            ? {
                reviewType: failedCurrentReviewStateForPreflight.reviewType,
                verdictToken:
                    failedCurrentReviewStateForPreflight.verdictToken
                    || failedCurrentReviewStateForPreflight.failToken
                    || 'FAILED',
                expandedNonTestFiles: failedReviewRemediationExpandedNonTestFiles,
                closedCycleRestart: reviewGateAlreadyPassed
                    ? {
                        boundary: 'REVIEW_GATE_PASSED',
                        command: scopeCoherentRestartCommand
                    }
                    : null,
                restartReviewCycleCommand: buildRestartReviewCycleCommand(
                    repoRoot,
                    cliPrefix,
                    taskId,
                    restartTaskIntent,
                    preflightCommandPath,
                    taskModePath,
                    [
                        ...failedReviewIgnoredRemediationChangedFiles,
                        ...(getPreflightRefreshCommandChangedFiles({
                            repoRoot, preflight, taskMode,
                            includeFullFailedReviewRemediationScope: true,
                            workspaceSnapshotRequest,
                            fallbackChangedFiles: preGuardWorkspaceReadiness.currentChangedFiles
                                ?? getPreflightRefreshChangedFiles(repoRoot, taskMode, preflight)
                        }) ?? []).filter((changedFile) => getTaskManualValidationBoundaryFiles(taskId, [changedFile]).length === 0)
                    ],
                    {
                        reviewType: failedCurrentReviewStateForPreflight.reviewType
                    }
                )
            }
            : null,
        coherentCycleReadiness,
        interruptedReviewRestartCommand: coherentCycleReadiness.reviewRestartOrigin
            ? buildPassedOriginRestartCommand(coherentCycleReadiness.reviewRestartOrigin, false) : undefined,
        navigatorCommand,
        postPreflightRulePack: {
            stage: resolveRulePackStage(rulePack),
            ready: postPreflightRulePackReadiness.ready,
            reason: postPreflightRulePackReadiness.reason,
            canBind: postPreflightRulePackReadiness.rebind?.can_bind === true,
            rebindReason: postPreflightRulePackReadiness.rebind?.reason,
            loadCommand: buildPostPreflightRulePackCommandForFiles(
                repoRoot,
                cliPrefix,
                taskId,
                getPostPreflightRuleFileNames(preflight, taskMode),
                taskModePath,
                preflightCommandPath,
                rulePackCommandPath
            ),
            bindCommand: buildPostPreflightRulePackBindCommand(repoRoot, cliPrefix, taskId, taskModePath,
                preflightCommandPath, rulePackCommandPath)
        },
        optionalSkillActivation: pendingOptionalSkillActivation
    });
    const preGuardDecision = selectProjectedDecisionRoute('pre-guard', 'normal', preGuardRoute);
    if (preGuardDecision) {
        const qualityChecklist = preGuardDecision.nextGate === 'classify-change' && qualityChecklistReadiness
            ? buildNextStepQualityChecklistSummary(
                markQualityChecklistReadinessStaleForWorkspace(qualityChecklistReadiness, preGuardDecision.reason)
            ) : resultBase.qualityChecklist;
        return buildDecisionRouteResult(preGuardDecision, { qualityChecklist });
    }

    const scopeBudgetGuardResolution = resolveNextStepGuardDecisionWithWorkflowConfigBoundary({
        readEvaluation: () => readScopeBudgetGuardEvaluation(
            repoRoot,
            preflight,
            profileSummary,
            requiredReviewTypes
        ),
        resolveDecisionRoute: (evaluation) => resolveScopeBudgetGuardDecisionRoute({
            evaluation,
            guardReason: evaluation?.should_block
                ? sanitizeScopeBudgetGuardSummary(evaluation)
                : null,
            materializeLatch: () => {
                const guardDetails = {
                    action: evaluation!.action,
                    profile_name: evaluation!.profile_name,
                    violations: evaluation!.violations.map((violation) => ({
                        metric: violation.metric,
                        actual: violation.actual,
                        limit: violation.limit,
                        warning_limit: violation.warning_limit,
                        blocking_limit: violation.blocking_limit,
                        severity: violation.severity
                    }))
                };
                return effects.run({
                    kind: 'materialize-scope-budget-split-latch',
                    summary: `Materialize the scope-budget split latch for ${taskId}`,
                    input: {
                        task_id: taskId,
                        preflight_sha256: preflightSha256,
                        guard_details: guardDetails
                    },
                    preview: () => ({
                        artifact_path: path.join(reviewsRoot, `${taskId}-split-required.json`),
                        artifact_sha256: '<planned>',
                        status_sync: { outcome: 'updated', error_message: null },
                        status_event_recorded: true,
                        latch_event_recorded: true,
                        wip_capture: null
                    } as ReturnType<typeof materializeSplitRequiredLatch>),
                    execute: () => materializeSplitRequiredLatch({
                        repoRoot,
                        eventsRoot,
                        reviewsRoot,
                        taskId,
                        guardKind: 'scope_budget',
                        guardReason: sanitizeScopeBudgetGuardSummary(evaluation!),
                        rawGuardSummary: evaluation!.summary_line,
                        preflightPath,
                        guardDetails
                    })
                });
            },
            formatArtifactPath: (artifactPath) => toRepoDisplayPath(repoRoot, artifactPath),
            presentArtifacts: coreArtifacts.present
        }),
        buildWorkflowConfigValidationRoute: (error) => ({
            status: 'BLOCKED',
            nextGate: 'workflow-config-validation',
            title: 'Validate workflow configuration before continuing.',
            reason: error instanceof Error ? error.message : String(error),
            commands: [
                buildCommand(
                    'Validate workflow config',
                    `${cliPrefix} workflow validate --target-root "."`
                )
            ]
        })
    });
    resultBase.warnings.push(...scopeBudgetGuardResolution.warnings);
    const scopeBudgetEffectRoute = buildPendingNextStepEffectRoute({
        customPreflightFlag,
        effects,
        repoRoot,
        eventsRoot,
        reviewsRoot,
        taskId,
        cliPrefix
    });
    const scopeBudgetDecision = selectProjectedDecisionRoute(
        'scope-budget-guard',
        scopeBudgetGuardResolution.kind,
        scopeBudgetEffectRoute ?? scopeBudgetGuardResolution.route
    );
    if (scopeBudgetDecision) {
        return buildDecisionRouteResult(scopeBudgetDecision);
    }

    let lostCurrentResultReviewTypes: readonly string[] = [];
    const reviewCycleGuardResolution = resolveNextStepGuardDecisionWithWorkflowConfigBoundary({
        readEvaluation: () => {
            const guardRead = readReviewCycleGuardEvaluation(repoRoot, eventsRoot, taskId);
            strictDecompositionGuardRead = guardRead;
            lostCurrentResultReviewTypes = guardRead.lostCurrentResultReviewTypes ?? [];
            return guardRead;
        },
        resolveDecisionRoute: ({ evaluation, latestFailedReview }) => resolveReviewCycleGuardDecisionRoute({
            evaluation,
            taskResetPreviewCommand: `${cliPrefix} gate task-reset --task-id ${quoteCommandValue(taskId)} --reopen --dry-run --repo-root "."`,
            getPendingRequiredReviewTypes: () => requiredReviewTypes.filter((reviewType) => {
                const state = reviewStates.find((candidate) => candidate.reviewType === reviewType);
                return !state || !reviewSatisfiedForCloseout(state);
            }),
            assessContinuation: (pendingReviewTypes) => assessReviewCycleContinuationEvidence({
                repoRoot,
                reviewsRoot,
                eventsRoot,
                taskId,
                evaluation: evaluation!,
                reviewPhase: {
                    required_review_types: requiredReviewTypes,
                    pending_required_review_types: pendingReviewTypes
                }
            }),
            buildOperatorBlock: () => buildReviewCycleOperatorBlock(
                evaluation!,
                latestFailedReview,
                { cliPrefix, taskId, repoRoot, eventsRoot, reviewsRoot }
            ),
            materializeLatch: () => {
                const guardDetails = {
                    action: evaluation!.action,
                    total_non_test_review_count: evaluation!.total_non_test_review_count,
                    failed_non_test_review_count: evaluation!.failed_non_test_review_count,
                    cumulative_total_non_test_review_count: evaluation!.attempt_diagnostics.cumulative_total_non_test_review_count,
                    cumulative_failed_non_test_review_count: evaluation!.attempt_diagnostics.cumulative_failed_non_test_review_count,
                    current_scope_total_non_test_review_count: evaluation!.current_scope_total_non_test_review_count,
                    current_scope_failed_non_test_review_count: evaluation!.current_scope_failed_non_test_review_count,
                    current_scope_counts_by_review_type: evaluation!.current_scope_counts_by_review_type,
                    fresh_non_test_review_count: evaluation!.attempt_diagnostics.fresh_non_test_review_count,
                    reused_non_test_review_count: evaluation!.attempt_diagnostics.reused_non_test_review_count,
                    fresh_reused_by_review_type: evaluation!.attempt_diagnostics.fresh_reused_by_review_type,
                    scope_hash_count_by_review_type: evaluation!.attempt_diagnostics.scope_hash_count_by_review_type,
                    top_scope_hashes_by_review_type: evaluation!.attempt_diagnostics.top_scope_hashes_by_review_type,
                    excluded_review_types: evaluation!.excluded_review_types,
                    violations: evaluation!.violations.map((violation) => ({
                        metric: violation.metric,
                        actual: violation.actual,
                        limit: violation.limit
                    }))
                };
                return effects.run({
                    kind: 'materialize-review-cycle-split-latch',
                    summary: `Materialize the review-cycle split latch for ${taskId}`,
                    input: {
                        task_id: taskId,
                        preflight_sha256: preflightSha256,
                        guard_details: guardDetails
                    },
                    preview: () => ({
                        artifact_path: path.join(reviewsRoot, `${taskId}-split-required.json`),
                        artifact_sha256: '<planned>',
                        status_sync: { outcome: 'updated', error_message: null },
                        status_event_recorded: true,
                        latch_event_recorded: true,
                        wip_capture: null
                    } as ReturnType<typeof materializeSplitRequiredLatch>),
                    execute: () => materializeSplitRequiredLatch({
                        repoRoot,
                        eventsRoot,
                        reviewsRoot,
                        taskId,
                        guardKind: 'review_cycle',
                        guardReason: buildReviewCycleOperatorBlock(
                            evaluation!,
                            latestFailedReview,
                            { cliPrefix, taskId, repoRoot, eventsRoot, reviewsRoot }
                        ).reason,
                        rawGuardSummary: evaluation!.summary_line,
                        preflightPath,
                        guardDetails
                    })
                });
            },
            materializeAutoSplitPrompt: (latchResult) => effects.run({
                kind: 'materialize-review-cycle-auto-split-prompt',
                summary: `Materialize the review-cycle auto-split prompt for ${taskId}`,
                input: {
                    task_id: taskId,
                    preflight_sha256: preflightSha256,
                    evaluation_summary: evaluation!.summary_line,
                    latest_failed_review: latestFailedReview,
                    cli_prefix: cliPrefix,
                    full_suite_command: fullSuiteConfig.command
                },
                preview: () => ({
                    kind: 'review_cycle_auto_split_prompt',
                    artifact_path: normalizePath(path.join(
                        'garda-agent-orchestrator',
                        'runtime',
                        'reviews',
                        `${taskId}-review-cycle-auto-split-prompt.md`
                    )),
                    artifact_sha256: '<planned>'
                } as ReturnType<typeof materializeReviewCycleAutoSplitPrompt>),
                execute: () => ['updated', 'already_synced'].includes(latchResult.status_sync.outcome)
                    ? materializeReviewCycleAutoSplitPrompt({
                    repoRoot,
                    reviewsRoot,
                    taskId,
                    evaluation: evaluation!,
                    latestFailedReview,
                    latchResult,
                    cliPrefix,
                    fullSuiteCommand: fullSuiteConfig.command
                }) : null
            }),
            buildContinuationCommand: () => buildReviewCycleContinuationCommand(
                cliPrefix,
                taskId,
                evaluation!
            ),
            buildSplitDecisionCommand: () => buildReviewCycleSplitDecisionCommand(
                repoRoot,
                cliPrefix,
                taskId,
                evaluation!,
                preflightPath
            ),
            formatArtifactPath: (artifactPath) => toRepoDisplayPath(repoRoot, artifactPath),
            presentArtifacts: coreArtifacts.present,
            defaultMissingArtifacts: resultBase.missingArtifacts
        }),
        buildWorkflowConfigValidationRoute: (error) => ({
            status: 'BLOCKED',
            nextGate: 'workflow-config-validation',
            title: 'Validate workflow configuration before continuing.',
            reason: error instanceof Error ? error.message : String(error),
            commands: [
                buildCommand(
                    'Validate workflow config',
                    `${cliPrefix} workflow validate --target-root "."`
                )
            ]
        })
    });
    resultBase.warnings.push(...reviewCycleGuardResolution.warnings);
    const reviewCycleEffectRoute = buildPendingNextStepEffectRoute({
        customPreflightFlag,
        effects,
        repoRoot,
        eventsRoot,
        reviewsRoot,
        taskId,
        cliPrefix
    });
    const reviewCycleDecision = selectProjectedDecisionRoute(
        'review-cycle-guard',
        reviewCycleGuardResolution.kind,
        reviewCycleEffectRoute ?? reviewCycleGuardResolution.route
    );
    if (reviewCycleDecision) {
        return buildDecisionRouteResult(reviewCycleDecision);
    }
    // The current result of a lane the task relies on lost its immutable report or receipt snapshot: that is lost
    // evidence of this review only, recovered by Garda through the evidence-only restart, never a task reset.
    const incompleteReview = reviewStates.some(state => !state.ready);
    const invalidatedReviewTypes = incompleteReview || lostCurrentResultReviewTypes.length
        ? collectUnpassedRestartInvalidatedReviewTypes({ reviewsRoot, taskId, requiredReviewTypes }) : [];
    const lostRecordedReviewTypes = incompleteReview
        ? collectLostRecordedReviewEvidenceTypes({ repoRoot, reviewsRoot, taskId }).filter(reviewType => {
            // A complete-looking receipt with invalid provenance must reach the existing trust check. If its
            // provenance is valid, changed recorded bytes are still lost evidence and must trigger recovery.
            const state = reviewStates.find(candidate => candidate.reviewType === reviewType);
            return !state || !state.ready || reviewStateHasSatisfiedEvidence(repoRoot, eventsRoot, taskId, state);
        }) : [];
    const lostHistoryReviewType = requiredReviewTypes.find(reviewType => !invalidatedReviewTypes.includes(reviewType)
        && (lostCurrentResultReviewTypes.includes(reviewType) || lostRecordedReviewTypes.includes(reviewType)));
    if (lostHistoryReviewType && preflight) {
        const lostHistoryTaskIntent = restartTaskIntent;
        const lostHistoryRoute = finalizeReviewEvidenceOnlyRestartRoute({
            status: 'BLOCKED' as const,
            nextGate: 'restart-review-cycle',
            title: `Recover lost '${lostHistoryReviewType}' review history evidence.`,
            reason: `The current recorded '${lostHistoryReviewType}' result lost its review report, receipt or validation evidence. `
                + `It counts toward the review-cycle guard from its signed verdict, and only the '${lostHistoryReviewType}' review `
                + 'whose evidence was lost repeats. Do not reconstruct the snapshot by hand.',
            commands: [buildCommand('Recover lost review evidence', buildRestartReviewCycleCommand(
                repoRoot, cliPrefix, taskId, lostHistoryTaskIntent, preflightCommandPath, taskModePath, [],
                { includeChangedFileScope: false, reviewType: lostHistoryReviewType, reviewEvidenceOnly: true }
            ))]
        }, () => ({
            repoRoot, reviewsRoot, eventsRoot, taskId, reviewType: lostHistoryReviewType, preflightPath, taskMode,
            workspaceSnapshotRequest, preflight: preflight as Record<string, unknown>, requiredReviewTypes,
            dependencyGraph: reviewDependencyGraph,
            ordinaryRestart: buildCommand('Restart review cycle', buildRestartReviewCycleCommand(
                repoRoot, cliPrefix, taskId, lostHistoryTaskIntent, preflightCommandPath, taskModePath, [],
                { reviewType: lostHistoryReviewType }
            ))
        }));
        if (lostHistoryRoute) return buildDecisionRouteResult(lostHistoryRoute);
    }

    const strictDecompositionBlock = buildStrictDecompositionContinuationBlock();
    const strictDecompositionDecision = selectProjectedDecisionRoute(
        'strict-decomposition',
        'split',
        strictDecompositionBlock
    );
    if (strictDecompositionDecision) {
        return buildDecisionRouteResult(strictDecompositionDecision);
    }

    const pendingOptionalSkillDecisionRoute = resolvePendingOptionalSkillDecisionRoute(
        pendingOptionalSkillActivation
    );
    const pendingOptionalSkillDecision = selectProjectedDecisionRoute(
        'optional-skill-activation',
        'normal',
        pendingOptionalSkillDecisionRoute
    );
    if (pendingOptionalSkillDecision) {
        return buildDecisionRouteResult(pendingOptionalSkillDecision);
    }

    const fullSuiteCommand = `${cliPrefix} gate task-test-validation --task-id "${taskId}" --preflight-path "${preflightCommandPath}" --repo-root "."`;
    let auditedNoOpState: {
        required: boolean;
        passed: boolean;
        evidenceStatus: string;
        command: string;
    } | null = null;
    const resolveAuditedNoOpState = () => {
        if (!auditedNoOpState) {
            const required = preflightRequiresAuditedNoOp(preflight);
            const evidence = required
                ? getNoOpEvidence(repoRoot, taskId, '', preflightCommandPath)
                : null;
            auditedNoOpState = {
                required,
                passed: evidence?.evidence_status === 'PASS'
                    && !!getCurrentNoOpEventSha256(repoRoot, taskId, evidence, eventsRoot),
                evidenceStatus: evidence?.evidence_status || 'EVIDENCE_FILE_MISSING',
                command: auditedNoOpCommand
            };
        }
        return auditedNoOpState;
    };
    if (preflight?.detection_source === 'git_staged_only' && zeroDiffAuditPolicyCurrent
        && preflightRequiresAuditedNoOp(preflight) && preflightWorkspaceReadiness.ready
        && isPlainRecord(preflight.triggers)
        && preflight.triggers.zero_diff_review_policy_refresh_allowed === true
        && !resolveAuditedNoOpState().passed) {
        return buildDecisionRouteResult({
            status: 'BLOCKED', nextGate: 'record-no-op',
            title: 'Bind the refreshed zero-diff audit policy.',
            reason: 'The authenticated staged audit policy is current. Bind a native no-op to its new preflight hash before continuing closeout.',
            commands: [{ label: 'Bind current audited no-op', command: auditedNoOpCommand }]
        });
    }
    const changedTestsScope = Array.isArray(preflight?.changed_files) ? preflight.changed_files.map(String) : [];
    const fullSuiteSelectionRequired = fullSuiteConfig.enabled && !fullSuiteNotRequiredForCurrentScope;
    const previousSelection = taskFullSuite.selection.status === 'stale' ? taskFullSuite.selection.previousSelection : undefined;
    const selectedPlan = taskFullSuite.selection.plan ?? previousSelection?.plan;
    const changedTests = fullSuiteSelectionRequired ? getChangedTestPaths(repoRoot, changedTestsScope,
        selectedPlan?.targets.map(target => target.path), selectedPlan?.support.map(item => item.path)) : [];
    const excludedTests = fullSuiteSelectionRequired && !taskFullSuite.selection.plan && !taskFullSuite.selection.legacyPlan
        ? getExcludedTestPaths(repoRoot, fullSuiteConfig.command, changedTests) : [];
    const selectionPolicy = isPlainRecord(workflowConfigRecord?.task_test_selection)
        ? workflowConfigRecord.task_test_selection : null;
    const requireSelectionConfirmation = selectionPolicy?.require_operator_confirmation === true;
    const recordedFailureRecheck = preflight && classifiedPreflightSha256 === preflightSha256
        && isPlainRecord(preflight.triggers) && preflight.triggers.recorded_failure_recheck === true
        ? readPreflightRecordedFailureRecheck(preflight) : null;
    const configuredTaskTestCommand = loadFullSuiteValidationConfig(repoRoot).command;
    // The selection is bound to its preflight and target bytes, so a restart's refresh expires it. When this task's
    // earlier authenticated selection still covers every changed test, offer it for an explicit re-confirmation.
    const buildSelectionProposal = (narrowFrom?: string) => {
        const recordedCommand = narrowFrom ? undefined : recordedFailureRecheck?.command;
        const proposal = buildTaskTestSelectionPrefill({ changedTests, carriedTargets: taskFullSuite.selection.targets,
            recordedTargets: recordedFailureRecheck?.targets ?? [], selectedPlan, previous: previousSelection, recordedCommand,
            recordedDeclaration: narrowFrom ? undefined : recordedFailureRecheck?.declaration, narrowFrom });
        const declaration = proposal.declaration ?? (proposal.mappingRequired.length ? { targets: [] } : undefined);
        return { ...proposal, declaration, command: buildTaskTestSelectionCommand(cliPrefix, taskId,
            proposal.focusedTargets, requireSelectionConfirmation, recordedCommand, proposal.previous, declaration) };
    };
    const selectionPrefill = buildSelectionProposal();
    const selectionRouteOptions = {
        testSelectionViolations: taskFullSuite.selection.status === 'stale'
            ? [taskFullSuite.selection.reason || STALE_TASK_TEST_SELECTION] : taskFullSuite.selection.status === 'missing'
                ? [MISSING_TASK_TEST_SELECTION] : formatFullSuiteTestSelectionViolations(excludedTests),
        testSelectionCommand: selectionPrefill.command,
        testSelectionDeclaration: selectionPrefill.declaration,
        testSelectionMappingRequired: selectionPrefill.mappingRequired,
        ...(selectionPrefill.previous ? { testSelectionReconfirmsPrevious: true } : {}),
        // Printed as a reference only while this task's own selection is current; otherwise it may be another task's.
        ...(taskTestSelectionCurrent ? { testSelectionReferenceCommand: configuredTaskTestCommand } : {}),
        testSelectionRequiresConfirmation: requireSelectionConfirmation
    };
    const selectedProjectCommand = taskTestSelectionCurrent && changedTests.length > 0
        && taskFullSuite.selection.command === configuredTaskTestCommand;
    const fullSuiteRepairTaskCommand =
        `${cliPrefix} gate materialize-full-suite-repair-task --task-id "${taskId}" --preflight-path "${preflightCommandPath}" --full-suite-artifact-path "${toRepoDisplayPath(repoRoot, readinessArtifacts.paths.fullSuiteValidationPath)}" --repo-root "."`;
    const failureArtifact = readinessArtifacts.fullSuiteValidation;
    const restoredOutOfScopeRepair = failureArtifact && fullSuiteCurrentArtifactMatchesCycleAndConfig
        && isRestoredFullSuiteRepairParent({ repoRoot, reviewsRoot, eventsRoot, taskId,
            fullSuiteArtifactPath: readinessArtifacts.paths.fullSuiteValidationPath, artifact: failureArtifact });
    const recordedFailures = fullSuiteSelectionRequired && taskFullSuite.selection.status === 'current'
        ? readRecordedOutOfScopeFailures(repoRoot, taskId) : [];
    const pendingFailureFollowUp = recordedFailures.length && !selectionRouteOptions.testSelectionViolations.length
        && recordedOutOfScopeFollowUpViolations(repoRoot, taskId).length;
    const followUpCommand = `${cliPrefix} gate materialize-review-follow-up-tasks --task-id "${taskId}" --review-type recorded-out-of-scope --repo-root "."`;
    // A failed project command (including old evidence without attribution) can be replaced by
    // a task selection. Once narrowed, a failure of the selected task tests needs normal repair.
    const broadFailure = failureArtifact?.status === 'FAILED' && fullSuiteCurrentArtifactMatchesCycleAndConfig
        && !fullSuiteTimeoutRepairTaskMaterialized
        && fullSuiteFailureExecuted(failureArtifact)
        && (failureArtifact.command === configuredTaskTestCommand
            || (!recordedFailures.length && (isBlockingOutOfScopeFullSuiteFailure(failureArtifact)
                || failureArtifact.out_of_scope_failure_detected === true)));
    const narrowedSelection = broadFailure && !pendingFailureFollowUp
        ? buildSelectionProposal(typeof failureArtifact?.command === 'string' ? failureArtifact.command : configuredTaskTestCommand) : null;
    const widenChangedFiles = pendingFailureFollowUp || broadFailure ? getPreflightRefreshCommandChangedFiles({
        repoRoot, preflight, taskMode, workspaceSnapshotRequest, fallbackChangedFiles: changedTestsScope
    }) : undefined;
    // The restart admits every replayed changed file outside the entry plan as an added file and requires the approval
    // to name each one, so the printed command lists them next to the repair placeholder.
    const enteredPlan = new Set(widenChangedFiles?.length ? getTaskModePlannedChangedFiles(taskMode) : []);
    const outOfScopeFailure = pendingFailureFollowUp || broadFailure
        ? {
            refs: Array.isArray(failureArtifact?.out_of_scope_failure_refs)
                ? failureArtifact.out_of_scope_failure_refs.map(String)
                : [],
            repairCommand: fullSuiteRepairTaskCommand,
            ...(narrowedSelection ? { narrowCommand: narrowedSelection.command, narrowDeclaration: narrowedSelection.declaration,
                narrowMappingRequired: narrowedSelection.mappingRequired } : {}),
            followUpCommand,
            referenceCommand: configuredTaskTestCommand,
            failedCommand: typeof failureArtifact?.command === 'string' ? failureArtifact.command : undefined,
            ...(restoredOutOfScopeRepair ? { restoredRepairValidationCommand: fullSuiteCommand } : {}),
            widenScopeCommand: buildCoherentCycleRestartCommand(repoRoot, taskId, preflightCommandPath, taskModePath, null, null, {
                plannedScopeExpansion: [...(widenChangedFiles ?? []).filter(file => !enteredPlan.has(file)),
                    '<operator-approved repair source path>'],
                operatorStatedTaskIntentChange: true,
                requiresOperatorConfirmation: taskMode?.orchestrator_work === true || taskMode?.workflow_config_work === true,
                changedFiles: widenChangedFiles,
                requiresReviewRestartApproval: reviewGateAlreadyPassed && !preGuardWorkspaceReadiness.ready
            })
        } : null;
    const fullSuiteRunMarkerRecoveryCommand =
            `${cliPrefix} gate full-suite-run-marker-recovery --task-id "${taskId}" --preflight-path "${preflightCommandPath}" --repo-root "."`;
    const fullSuiteRunMarkerCleanupCommand =
            `${cliPrefix} gate full-suite-run-marker-recovery --task-id "${taskId}" --preflight-path "${preflightCommandPath}" --clear-dead-marker --operator-confirmed yes --repo-root "."`;
    const fullSuiteMarkerRouting = {
        runMarkerRecoveryCommand: fullSuiteRunMarkerRecoveryCommand,
        runMarkerCleanupCommand: fullSuiteRunMarkerCleanupCommand,
        interruptedRun: interruptedFullSuiteRun,
        unresolvedRunMarkerPath: unresolvedFullSuiteRunMarkerPath,
        commandText: fullSuiteConfig.command, command: fullSuiteCommand,
        timeoutForecastLine: fullSuiteTimeoutForecastLine, navigatorCommand
    };
    const resolveFullSuiteLifecycleRoute = () => {
        return resolveFullSuiteDecisionRoute({
            enabled: fullSuiteConfig.enabled,
            placement: fullSuiteConfig.placement,
            notRequiredForCurrentScope: fullSuiteNotRequiredForCurrentScope,
            gateStatus: fullSuiteCurrentGateStatus,
            gatePassed: fullSuiteGatePassed,
            executionIntegrityViolations: taskFullSuite.selection.status === 'current' && readinessArtifacts.fullSuiteValidation
                ? fullSuiteProcessViolations : [],
            timeoutBlockerExhausted: fullSuiteTimeoutBlockerExhausted,
            timeoutRepairTaskProposal: fullSuiteTimeoutRepairTaskProposal.summary,
            repeatedTimeoutBlockerAnalysis: fullSuiteTimeoutRepairTaskProposal.repeatedBlockerAnalysis,
            timeoutRepairTaskCommand: fullSuiteTimeoutRepairTaskProposal.suggestedTaskId
                ? fullSuiteRepairTaskCommand
                : null,
            timeoutRepairTaskMaterialized: fullSuiteTimeoutRepairTaskMaterialized,
            taskRepairCommand: fullSuiteRepairTaskCommand,
            timedOutRetryAvailable: fullSuiteTimedOutRetryAvailable,
            transientRetryEvidenceAvailable: fullSuiteManualRetryEvidence.available,
            transientRetryEvidenceReason: fullSuiteManualRetryEvidence.reason,
            targetedDiagnosticRetryAvailable: fullSuiteTargetedDiagnosticEvidence.available,
            targetedDiagnosticRetryReason: fullSuiteTargetedDiagnosticEvidence.reason,
            configPath: fullSuiteSummary.config_path,
            ...fullSuiteMarkerRouting,
            ...selectionRouteOptions,
            ...(selectedProjectCommand || fullSuiteCurrentGateStatus === 'FAIL'
                ? { testSelectionReselectCommand: selectionRouteOptions.testSelectionCommand } : {}),
            outOfScopeFailure,
            nextReviewType: reviewLaunchPlan.next_review_type
        });
    };
    // An authenticated fix_now failure on the unchanged reviewed tree needs a fix before anything else. Recording
    // that failure can change the canonical validation obligations, so the quality checklist and the review context
    // look stale; refreshing them on unchanged code would only lead to a new reviewer for the same defect. The
    // refresh is postponed, not skipped: the fix changes the workspace, which reopens preflight, compile, the
    // checklist and the review context before the failed lane is reviewed again.
    const unchangedScopeFixNowState = preflight && preflightSha256 && strictPreGuardWorkspaceReadiness.ready
        ? resolveUnchangedScopeFixNowRemediationState({
            repoRoot, taskId, preflightSha256, reviewStates, preferredReviewType: reviewLaunchPlan.next_review_type
        }) ?? rebuiltContextFixNowState ?? null
        : null;
    const unchangedScopeFixNowRoute: NextStepDecisionRoutePayload | null = unchangedScopeFixNowState
        ? buildFailedReviewImplementationRoute({
            reviewType: unchangedScopeFixNowState.reviewType,
            verdictToken: unchangedScopeFixNowState.verdictToken || unchangedScopeFixNowState.failToken || 'FAILED',
            downstreamReviewTypes: getDownstreamReviewTypesFor(
                unchangedScopeFixNowState.reviewType,
                requiredReviewTypes,
                summary.required_reviews,
                reviewPolicy.mode,
                reviewDependencyGraph
            ),
            rerunNavigator: buildCommand('Rerun navigator after fixing implementation', navigatorCommand),
            postponedRefresh: 'The reviewed code is unchanged, so quality-checklist and review-context refreshes wait '
                + 'until the fix; they run again with the refreshed preflight and compile before the re-review.'
        })
        : null;
    let qualityChecklistInvocation: ReturnType<typeof buildQualityChecklistInvocation> | null = null;
    const readQualityChecklistInvocation = () => qualityChecklistInvocation ??= buildQualityChecklistInvocation(repoRoot,
        cliPrefix, taskId, preflightCommandPath, qualityChecklistReadiness?.answersTemplatePath);
    const validationDecisionRoute = auditedNoOpRebindRoute ?? unchangedScopeFixNowRoute ?? resolveValidationDecisionRoute({
        resolveDeclaredValidationRoute: () => resolveDeclaredValidationDecisionRoute({
            readiness: qualityChecklistReadiness, cliPrefix, taskId, preflightPath: preflightCommandPath,
            refreshPreflight: () => ({ command: buildWorkspaceRefreshCommand() }),
            readRecordedInvocation: cases => readRecordedCaseInvocation(repoRoot, taskId, preflightPath, cases)
        }),
        lifecycleGateIds: getActiveTaskLifecycleGateIds('validation', {
            // Required reviews still need current validation on audited zero-diff tasks.
            changes_exist: !fullSuiteNotRequiredForZeroDiffNoReviewableScope,
            optional_quality_checks_enabled: qualityChecklistReadiness?.enabled === true,
            full_suite_after_compile_before_reviews:
                fullSuiteConfig.enabled && fullSuiteConfig.placement === 'after_compile_before_reviews'
        }),
        // Checklist evidence still to be recorded: its selected focused cases run first, so it is recorded once.
        resolveChecklistFocusedRunRoute: () => {
            if (!qualityChecklistReadiness || qualityChecklistReadiness.enabled !== true || qualityChecklistReadiness.required !== true
                || (qualityChecklistReadiness.ready && qualityChecklistReadiness.evidenceStatus === 'current')) return null;
            const invocation = readQualityChecklistInvocation();
            return invocation.command
                ? resolveFocusedRunBeforeChecklistRoute({ phases: invocation.candidateValidationPhases, cliPrefix, taskId,
                    preflightPath: preflightCommandPath,
                    readRecordedInvocation: cases => readRecordedCaseInvocation(repoRoot, taskId, preflightPath, cases) })
                : null;
        },
        resolveQualityChecklistRoute: () => {
            if (!qualityChecklistReadiness || (qualityChecklistReadiness.ready && qualityChecklistReadiness.evidenceStatus === 'current'
                && qualityChecklistReadiness.validationPhases?.execution === 'OBSERVED')) return null;
            const invocation = readQualityChecklistInvocation();
            return resolveNextStepQualityChecklistRoute({
                enabled: qualityChecklistReadiness.enabled,
                required: qualityChecklistReadiness.required,
                ready: qualityChecklistReadiness.ready,
                status: qualityChecklistReadiness.status,
                reason: qualityChecklistReadiness.reason,
                actionRequiredSummary: qualityChecklistReadiness.actionRequiredSummary,
                answersTemplatePath: qualityChecklistReadiness.answersTemplatePath
                    ? toRepoDisplayPath(repoRoot, qualityChecklistReadiness.answersTemplatePath)
                    : null,
                command: invocation.command
            });
        },
        resolveBaselineOnlyPreImplementationRoute: () => recordedFailureRecheck ? null : buildBaselineOnlyPreImplementationRoute({
            repoRoot,
            cliPrefix,
            taskEntry,
            taskMode,
            preflight,
            auditedNoOpPassed: resolveAuditedNoOpState().passed,
            preflightCommandPath,
            rulePackCommandPath
        }),
        resolveTestFirstExpectedFailureRoute: () => buildTestFirstExpectedFailureRoute({
            rulePackCommandPath,
            repoRoot,
            reviewsRoot,
            eventsRoot,
            taskId,
            taskEntry,
            preflight,
            preflightPath,
            preflightCommandPath,
            cliPrefix,
            workspaceReady: preflightWorkspaceReadiness.ready,
            currentChangedFiles: preflightWorkspaceReadiness.currentChangedFiles
        }),
        resolveCompileGateRoute: () => {
            const semanticCompileAccepted = semanticResumeReusable && semanticCycleResume.accepted_compile;
            const currentCompileReadiness = semanticCompileAccepted
                ? { ready: true, reason: semanticCycleResume.reason }
                : preflight
                ? readCompileReadiness(
                    repoRoot,
                    reviewsRoot,
                    eventsRoot,
                    taskId,
                    preflightPath,
                    workspaceSnapshotRequest
                )
                : { ready: false, reason: 'No current preflight exists.' };
            // A compile artifact that still binds the refreshed preflight's bytes looks current, but its
            // COMPILE_GATE_PASSED predates that preflight and completion would reject the order. Running
            // compile-gate again records a pass after the preflight, so that is the whole recovery.
            const olderCompilePass = semanticCompileAccepted ? undefined : coherentCycleReadiness.compilePassBeforePreflight;
            const compileReadiness = olderCompilePass && currentCompileReadiness.ready
                ? {
                    ready: false,
                    reason: `COMPILE_GATE_PASSED (seq ${olderCompilePass.compileSequence}) predates the latest PREFLIGHT_CLASSIFIED ` +
                        `(seq ${olderCompilePass.preflightSequence}), so that compile pass cannot anchor the refreshed preflight. ` +
                        'Run compile-gate again to record a compile pass after it.',
                    recoveryGate: undefined
                }
                : currentCompileReadiness;
            return resolveNextStepCompileGateRoute({
                compileCommandUnconfigured: isPlainRecord(workflowConfigRecord?.compile_gate)
                    && workflowConfigRecord.compile_gate.command === UNCONFIGURED_COMPILE_GATE_COMMAND,
                retryStoredCompileCommand: currentCompileReadiness.retryStoredCompileCommand,
                planDriftExtraFiles: readLastCompilePlanDriftExtraFiles({
                    repoRoot, reviewsRoot, eventsRoot, taskId, preflight, preflightPath, preflightSha256, taskMode, taskModePath
                }),
                compileGatePassed: semanticCompileAccepted || isGatePassed(summary, 'compile-gate'),
                ready: compileReadiness.ready,
                reason: compileReadiness.reason,
                recoveryGate: compileReadiness.recoveryGate,
                restartTaskModeCommand: buildOrchestratorWorkRestartCommand(
                    repoRoot,
                    cliPrefix,
                    taskId,
                    taskMode
                ),
                get refreshPreflightCommand() {
                    return buildAuthenticatedScopeClassifyChangeCommand({
                        rulePackCommandPath,
                        repoRoot,
                        cliPrefix,
                        taskId,
                        taskMode,
                        taskModePath,
                        preflightCommandPath,
                        includePlannedScope: false,
                        taskIntent: classifyTaskIntent,
                        taskQueueEntries: taskEntries,
                        changedFiles: getPreflightRefreshCommandChangedFiles({
                            repoRoot,
                            preflight,
                            taskMode,
                            workspaceSnapshotRequest,
                            fallbackChangedFiles: preflightWorkspaceReadiness.currentChangedFiles
                                ?? getPreflightRefreshChangedFiles(repoRoot, taskMode, preflight)
                        })
                    });
                },
                compileCommand: buildCompileGateCommand(repoRoot, cliPrefix, taskId, preflightCommandPath, taskModePath,
                    rulePackCommandPath)
            });
        },
        resolveAuditedNoOpState,
        resolveFullSuiteValidationRoute: resolveFullSuiteLifecycleRoute
    });
    const validationDecision = selectProjectedDecisionRoute(
        'validation',
        validationDecisionRoute?.nextGate === 'record-no-op' ? 'audited-no-op' : 'normal',
        validationDecisionRoute
    );
    if (validationDecision) {
        if (unchangedScopeFixNowState && validationDecisionRoute === unchangedScopeFixNowRoute) {
            const failedReviewType = unchangedScopeFixNowState.reviewType;
            return buildDecisionRouteResult(validationDecision, {
                review: {
                    ...reviewSummary,
                    launchable_review_types: [],
                    blocked_review_lanes: reviewSummary.blocked_review_lanes.filter(lane => lane.review_type !== failedReviewType),
                    failed_review_type: failedReviewType,
                    next_review_type: failedReviewType,
                    blocked_review_dependencies: []
                }
            });
        }
        const withTimedOutAttempt = (route: NextStepDecisionRoutePayload): NextStepDecisionRoutePayload => resolveTimedOutIntermediateRoute({
            route, readAttempt: () => readTimedOutIntermediateAttempt(repoRoot, taskId), cliPrefix, taskId, preflightCommandPath
        });
        return buildDecisionRouteResult(withTimedOutAttempt(validationDecision));
    }
    const baselineCheckRoute = fullSuiteNotRequiredForZeroDiffNoReviewableScope && resolveAuditedNoOpState().passed
        ? null : resolveBaselineCheckRoute({ repoRoot, taskId, taskTestValidationCommand: fullSuiteCommand });
    if (baselineCheckRoute) {
        const testSelection = baselineCheckRoute.nextGate === 'full-suite-validation' && fullSuiteSelectionRequired
            ? resolveTestSelectionRoute(selectionRouteOptions) : null;
        return buildDecisionRouteResult(testSelection ?? baselineCheckRoute);
    }

    const reviewBoundaryDecisionRoute = resolveFirstActiveTaskLifecycleGate(
        getActiveTaskLifecycleGateIds('review', {
            reviews_required: requiredReviewTypes.length > 0,
            full_suite_before_review_checkpoint:
                fullSuiteConfig.enabled && fullSuiteConfig.placement === 'before_test_review'
        }),
        { 'full-suite-validation': resolveFullSuiteLifecycleRoute }
    );
    const reviewBoundaryDecision = selectProjectedDecisionRoute(
        'review-boundary',
        'normal',
        reviewBoundaryDecisionRoute
    );
    if (reviewBoundaryDecision) {
        return buildDecisionRouteResult(reviewBoundaryDecision);
    }

    if (preflight && taskRequiresExpectedRed(repoRoot, taskId)) {
        try {
            // Lane resolution can throw too (no capable code/test lane); like other non-RED
            // errors it must reach the existing gate routes instead of crashing the navigator.
            const semanticLane = resolveValidationSemanticReviewLanes(
                preflight.effective_review_snapshot as EffectiveReviewSnapshot)[0];
            if (semanticLane) {
                resolveAuthoritativeReviewValidationObligations({ repoRoot, preflight, preflightPath,
                    taskModePath, reviewType: semanticLane });
            }
        } catch (error) {
            if (error instanceof ExpectedRedEvidenceError) {
                const green = error.needsGreen ? buildRetainedRedGreenCommands(repoRoot, taskId, preflightPath, cliPrefix,
                    preflightCommandPath, 'Record current task GREEN') : null;
                return buildDecisionRouteResult({
                    status: 'BLOCKED', nextGate: error.needsGreen ? 'run-intermediate-command' : 'test-first-expected-red-stale',
                    title: error.needsGreen ? 'Record current GREEN before reviewing the retained RED.'
                        : 'Retained expected-RED cannot support review; choose how to continue.',
                    reason: error.message + (green ? ` ${EXACT_RECORDED_COMMAND_GUIDANCE}` : ''),
                    commands: green ?? (error.needsGreen ? [buildCommand('Record current task GREEN',
                        `${cliPrefix} gate run-intermediate-command --task-id ${quoteCommandValue(taskId)}`
                        + ' --command-source targeted-test --command "<task-test-command>"'
                        + ` --preflight-path ${quoteCommandValue(preflightCommandPath)} --repo-root "."`)] : buildStaleRedCommands(repoRoot, taskId, preflightPath, cliPrefix, preflightCommandPath))
                });
            }
            // Non-RED validation errors retain their existing gate recovery routes.
        }
    }

    if (reviewLaunchPlan.next_review_type) {
        // Rebind preserved lanes before preparing another reviewer: a later rebind changes
        // downstream inputs and would otherwise make that fresh review stale immediately.
        const dependencyRebindRoute = resolveDownstreamDependencyRebindDecisionRoute({
            repoRoot, eventsRoot, reviewsRoot, taskId, cliPrefix, preflight, preflightPath,
            preflightCommandPath, preflightSha256, taskMode, taskModePath, reviewGateAlreadyPassed,
            requiredReviewTypes, requiredReviews: summary.required_reviews, reviewPolicyMode: reviewPolicy.mode, reviewStates
        });
        if (dependencyRebindRoute) return buildDecisionRouteResult(dependencyRebindRoute);
        const reviewType = reviewLaunchPlan.next_review_type;
        const state = reviewStates.find((candidate) => candidate.reviewType === reviewType);
        const currentReviewReuseRecorded = state
            ? state.reusedExistingReview && timelineHasReviewReuseRecordedAfterCompile(eventsRoot, taskId, state)
            : false;
        const currentReviewEvidenceSatisfied = state
            ? reviewSatisfiedForCloseout(state)
            : false;
        const currentReviewRecordedEvidenceCurrent = state
            ? reviewStateHasCurrentRecordedEvidence(repoRoot, eventsRoot, taskId, state)
            : false;
        const currentReviewContextInvocationAttested = state
            ? timelineHasDelegatedReviewInvocationForCurrentContext(repoRoot, eventsRoot, taskId, state)
            : false;
        const currentReviewContextPrepared = state
            ? timelineHasReviewContextPreparedAfterCompile(eventsRoot, taskId, reviewType, state.contextPath)
            : false;
        const currentReviewerLaunchArtifactEvidence = state
            ? getCurrentReviewerLaunchArtifactEvidenceForInvocation(repoRoot, eventsRoot, taskId, state)
            : null;
        const dependencies = reviewLaunchPlan.blocked_review_dependencies;
        const reviewDepth = getEffectiveDepthForPostPreflightRules(preflight, taskMode);
        const scopedDiffMetadataPath = path.join(reviewsRoot, `${taskId}-${reviewType}-scoped.json`);
        const scopedDiffOutputPath = path.join(reviewsRoot, `${taskId}-${reviewType}-scoped.diff`);
        const scopedDiffReadiness = scopedDiffExpectedForReview({
            preflight,
            reviewType
        })
            ? getScopedDiffMetadataReadiness({
                metadataPath: scopedDiffMetadataPath,
                preflight,
                preflightPath,
                preflightSha256,
                reviewType
            })
            : { ready: true, reason: 'Scoped diff metadata is not required for this review context.' };
        const reviewerReadinessChain = buildReviewerReadinessChainSummary(
            repoRoot,
            eventsRoot,
            taskId,
            reviewType,
            state,
            reviewSatisfiedForCloseout
        );
        const resolveFindingsFollowUpRoute = (): NextStepDecisionRoutePayload | null => {
            const dispositionArtifactPath = state?.reviewFindingsDispositionArtifactPath
                || path.join(reviewsRoot, `${taskId}-${reviewType}-findings-disposition.json`);
            const followUpArtifactPath = state?.reviewFindingsFollowUpArtifactPath
                || dispositionArtifactPath.replace(/-findings-disposition\.json$/u, '-findings-follow-ups.json');
            return resolveFindingsFollowUpLifecycleRoute({
                reviewType,
                findingsDispositionReady: Boolean(
                    state?.reviewFindingsDisposition
                    && state.ready
                    && currentReviewRecordedEvidenceCurrent
                ),
                followUpCount: state?.reviewFindingsDisposition?.counts_by_action.create_follow_up || 0,
                followUpSatisfied: Boolean(state?.reviewFindingsFollowUpSatisfied),
                groupedByParent: state?.reviewFollowUpMaterializationMode === 'grouped_by_parent',
                validationArtifactDisplayPath: state?.reviewFindingsValidationArtifactPath
                    ? formatNextStepInlineValue(toRepoDisplayPath(repoRoot, state.reviewFindingsValidationArtifactPath))
                    : null,
                materializeFollowUpsCommand: buildCommand(
                    'Materialize review follow-up tasks',
                    `${cliPrefix} gate materialize-review-follow-up-tasks ` +
                    `--task-id "${taskId}" ` +
                    `--review-type "${reviewType}" ` +
                    `--disposition-artifact-path "${toRepoDisplayPath(repoRoot, dispositionArtifactPath)}" ` +
                    `--receipt-path "${toRepoDisplayPath(repoRoot, state?.receiptPath || path.join(reviewsRoot, `${taskId}-${reviewType}-receipt.json`))}" ` +
                    `--artifact-path "${toRepoDisplayPath(repoRoot, followUpArtifactPath)}" ` +
                        '--repo-root "."'
                )
            });
        };
        const resolveCurrentCycleReuseDecisionRoute = (): NextStepDecisionRoutePayload | null => {
            // Preparation already attempted authenticated reuse. Without accepted reuse or a current
            // invocation, continue to delegation instead of retrying the same rejected reuse indefinitely.
            if (currentReviewContextPrepared && !currentReviewContextInvocationAttested && !currentReviewReuseRecorded) {
                return null;
            }
            // A reviewer launched and attested for the current launch artifact after this review was recorded
            // supersedes it: its output must be recorded. Reuse of the superseded review cannot bind it, so
            // offering reuse here would only repeat an accepted, skipped rebuild forever.
            const recordedLaunchArtifactSha256 = String(state?.reviewerProvenance?.reviewer_launch_artifact_sha256 || '').trim().toLowerCase();
            const currentLaunchArtifactSha256 = String(currentReviewerLaunchArtifactEvidence?.sha256 || '').trim().toLowerCase();
            if (currentReviewContextInvocationAttested && recordedLaunchArtifactSha256 && currentLaunchArtifactSha256
                && recordedLaunchArtifactSha256 !== currentLaunchArtifactSha256) {
                return null;
            }
            const currentCycleReuseCandidate = Boolean(
                state
                && state.ready
                && state.contextExists
                && state.domainScopeCurrent
                && !state.failed
                && !getHiddenReviewTimingTrustRemediation(eventsRoot, taskId, state)
                && !currentReviewEvidenceSatisfied
            );
            return resolveCurrentCycleReviewReuseRoute({
                reviewType,
                stateReady: Boolean(state?.ready && !getHiddenReviewTimingTrustRemediation(eventsRoot, taskId, state)),
                contextExists: Boolean(state?.contextExists),
                domainScopeCurrent: Boolean(state?.domainScopeCurrent),
                reviewFailed: Boolean(state?.failed),
                currentReviewEvidenceSatisfied,
                postReviewGateFreshnessRecoveryActive,
                postReviewGateFreshnessRecoveryReason,
                scopedDiffReadiness,
                reviewerReadinessChain,
                reviewContextChain: currentCycleReuseCandidate
                    ? buildReviewGateChainStatusSummary({
                        repoRoot,
                        eventsRoot,
                        taskId,
                        reviewType,
                        edgeId: postReviewGateFreshnessRecoveryActive
                            ? 'post-review-gate-to-review-reuse'
                            : 'compile-to-review-reuse',
                        reason: postReviewGateFreshnessRecoveryActive
                            ? `post-review gate freshness recovery must materialize '${reviewType}' current-cycle reuse before closeout`
                            : `latest compile evidence is current before materializing '${reviewType}' current-cycle review reuse`,
                        preflightPath: preflightCommandPath,
                        reviewContextPath: state?.contextPath ? toRepoDisplayPath(repoRoot, state.contextPath) : undefined,
                        depth: reviewDepth
                    })
                    : '',
                commands: {
                    buildScopedDiff: buildCommand(
                        'Build scoped diff',
                        buildScopedDiffCommand({
                            cliPrefix,
                            reviewType,
                            preflightCommandPath,
                            outputPath: toRepoDisplayPath(repoRoot, scopedDiffOutputPath),
                            metadataPath: toRepoDisplayPath(repoRoot, scopedDiffMetadataPath)
                        })
                    ),
                    buildReviewContext: buildCommand(
                        'Build review context',
                        buildReviewContextCommand(
                            repoRoot,
                            cliPrefix,
                            taskId,
                            reviewType,
                            reviewDepth,
                            preflightCommandPath,
                            taskModePath
                        )
                    )
                }
            });
        };
        const resolveDependencyPreparationRoute = (): NextStepDecisionRoutePayload | null => {
            const refusal = findRecordedReviewerHandoffInputRefusal({ repoRoot, eventsRoot, taskId, reviewType,
                contextPath: state?.contextPath || path.join(reviewsRoot, `${taskId}-${reviewType}-review-context.json`),
                gateName: 'build-review-context', upstreamOnly: true,
                dependencyOptions: preflight ? { preflightPath, preflightPayload: preflight, taskModePath } : undefined });
            if (refusal && typeof refusal !== 'string') {
                const upstreamReviewType = refusal.upstreamReviewType;
                const taskIntent = restartTaskIntent;
                return finalizeReviewEvidenceOnlyRestartRoute({ status: 'BLOCKED', nextGate: 'restart-review-cycle',
                    title: `Recover lost '${upstreamReviewType}' reviewer evidence.`,
                    reason: `${refusal.refusal} The upstream gate still refuses these inputs. Repeat only '${upstreamReviewType}'.`,
                    commands: [buildCommand('Recover upstream review evidence', buildRestartReviewCycleCommand(
                        repoRoot, cliPrefix, taskId, taskIntent, preflightCommandPath, taskModePath, [],
                        { includeChangedFileScope: false, reviewType: upstreamReviewType, reviewEvidenceOnly: true }
                    ))] }, () => buildEvidenceOnlyRestartOptions(taskIntent, upstreamReviewType));
            }
            return resolveReviewLaunchableLanePreparationRoute({
                reviewPolicyMode: reviewPolicy.mode,
                reviewType,
                dependencies,
                dependencyDetails: dependencies.length > 0
                    ? describeBlockedReviewDependencies(dependencies, reviewStates)
                    : '',
                reviewerReadinessChain,
                reviewContextChain: '',
                scopedDiffReadiness: { ready: true, reason: '' },
                stateExists: true,
                contextExists: true,
                contextCurrent: true,
                contextDetailsSuffix: '',
                commands: {
                    finishUpstreamReview: buildCommand(
                        'Finish upstream review first',
                        navigatorCommand
                    ),
                    buildScopedDiff: buildCommand('Build scoped diff', navigatorCommand),
                    buildReviewContext: buildCommand('Build review context', navigatorCommand)
                }
            });
        };
        const resolveStrictSequentialUpstreamReuseDecisionRoute =
            (): NextStepDecisionRoutePayload | null => {
            const strictSequentialUpstreamReuse = findStrictSequentialUpstreamNeedingCurrentCycleReuse({
                repoRoot,
                eventsRoot,
                taskId,
                targetReviewType: reviewType,
                requiredReviews: summary.required_reviews,
                policyMode: reviewPolicy.mode,
                reviewStates
            });
            if (!strictSequentialUpstreamReuse) {
                return null;
            }
            const upstreamReviewType = strictSequentialUpstreamReuse.upstreamReviewType;
            const upstreamState = strictSequentialUpstreamReuse.upstreamState;
            const upstreamScopedDiffMetadataPath = path.join(reviewsRoot, `${taskId}-${upstreamReviewType}-scoped.json`);
            const upstreamScopedDiffOutputPath = path.join(reviewsRoot, `${taskId}-${upstreamReviewType}-scoped.diff`);
            const upstreamScopedDiffReadiness = scopedDiffExpectedForReview({
                preflight,
                reviewType: upstreamReviewType
            })
                ? getScopedDiffMetadataReadiness({
                    metadataPath: upstreamScopedDiffMetadataPath,
                    preflight,
                    preflightPath,
                    preflightSha256,
                    reviewType: upstreamReviewType
                })
                : { ready: true, reason: 'Scoped diff metadata is not required for this review context.' };
            const upstreamReviewerReadinessChain = buildReviewerReadinessChainSummary(
                repoRoot,
                eventsRoot,
                taskId,
                upstreamReviewType,
                upstreamState,
                reviewSatisfiedForCloseout
            );
            const upstreamReviewContextChain = buildReviewGateChainStatusSummary({
                repoRoot,
                eventsRoot,
                taskId,
                reviewType: upstreamReviewType,
                edgeId: 'compile-to-review-context',
                reason:
                    `latest compile evidence is current before materializing '${upstreamReviewType}' review reuse ` +
                    `for downstream '${reviewType}' preparation`,
                preflightPath: preflightCommandPath,
                reviewContextPath: upstreamState.contextPath
                    ? toRepoDisplayPath(repoRoot, upstreamState.contextPath)
                    : undefined,
                depth: reviewDepth
            });
            return resolveStrictSequentialUpstreamReuseRoute({
                reviewPolicyMode: reviewPolicy.mode,
                downstreamReviewType: reviewType,
                upstreamReviewType,
                reuseCandidateHint: getBuildReviewContextReuseCandidateHint(eventsRoot, taskId, upstreamState),
                upstreamScopedDiffReadiness,
                upstreamReviewerReadinessChain,
                upstreamReviewContextChain,
                commands: {
                    buildScopedDiff: buildCommand(
                        'Build scoped diff',
                        buildScopedDiffCommand({
                            cliPrefix,
                            reviewType: upstreamReviewType,
                            preflightCommandPath,
                            outputPath: toRepoDisplayPath(repoRoot, upstreamScopedDiffOutputPath),
                            metadataPath: toRepoDisplayPath(repoRoot, upstreamScopedDiffMetadataPath)
                        })
                    ),
                    buildReviewContext: buildCommand(
                        'Build upstream review context',
                        buildReviewContextCommand(repoRoot, cliPrefix, taskId, upstreamReviewType, reviewDepth, preflightCommandPath, taskModePath)
                    )
                }
            });
        };
        const buildEvidenceOnlyRestartOptions = (taskIntent: string, targetReviewType = reviewType) => ({
            repoRoot, reviewsRoot, eventsRoot, taskId, reviewType: targetReviewType, preflightPath, taskMode, workspaceSnapshotRequest,
            preflight: preflight as Record<string, unknown>,
            requiredReviewTypes,
            dependencyGraph: reviewDependencyGraph,
            ordinaryRestart: buildCommand('Restart review cycle', buildRestartReviewCycleCommand(
                repoRoot, cliPrefix, taskId, taskIntent, preflightCommandPath, taskModePath, [], { reviewType: targetReviewType }
            ))
        });
        const resolveFailedReviewDecisionRoute = (): NextStepDecisionRoutePayload | null => {
            if (!state?.failed) {
                return null;
            }
            const taskIntent = restartTaskIntent;
            const downstreamReviewTypes = getDownstreamReviewTypesFor(
                reviewType,
                requiredReviewTypes,
                summary.required_reviews,
                reviewPolicy.mode,
                reviewDependencyGraph
            );
            const reviewContextChain = buildReviewGateChainStatusSummary({
                repoRoot,
                eventsRoot,
                taskId,
                reviewType,
                edgeId: 'compile-to-review-context',
                reason: `latest compile evidence is current before rebuilding '${reviewType}' review context`,
                preflightPath: preflightCommandPath,
                reviewContextPath: state.contextPath ? toRepoDisplayPath(repoRoot, state.contextPath) : undefined,
                depth: reviewDepth
            });
            const requiredFocusedTestPath = state.failureKind === 'missing-focused-validation-evidence'
                ? readFocusedTestRequiredByReview({
                    taskId,
                    reviewType,
                    reviewArtifactPath: state.artifactPath
                })
                : null;
            const focusedRecoveryCoverageContractSha256 = state.failureKind === 'missing-focused-validation-evidence'
                ? buildFocusedRecoveryCoverageContractSha256({
                    reviewType,
                    preflight: preflight as Record<string, unknown>,
                    repoRoot,
                    preflightPath
                })
                : null;
            const focusedIntermediateEvidence = state.failureKind === 'missing-focused-validation-evidence'
                ? readPostReviewFocusedIntermediateEvidence({
                    repoRoot,
                    reviewsRoot,
                    eventsRoot,
                    taskId,
                    reviewType,
                    reviewArtifactPath: state.artifactPath,
                    reviewResultRecordedAtUtc: state.reviewResultRecordedAtUtc,
                    reviewerProvenanceTaskSequence: state.reviewerProvenance?.task_sequence ?? null,
                    changedFiles: getPreflightChangedFilesForReviewRemediation(preflight),
                    expectedPreflightPath: preflightPath,
                    expectedPreflightSha256: preflightSha256,
                    expectedCoverageContractSha256: focusedRecoveryCoverageContractSha256
                })
                : { available: false, reason: null };
            const reviewerResultRecoveryIdentity = [
                'review-validation-rejected',
                'review-correction-transport-selection-required'
            ].includes(state.failureKind || '')
                ? resolveReviewerResultRecoveryIdentity({
                    launchState: currentReviewerLaunchArtifactEvidence?.state === 'provider_failed'
                        ? 'launched'
                        : currentReviewerLaunchArtifactEvidence?.state || 'missing_or_invalid',
                    launchReviewerIdentity: currentReviewerLaunchArtifactEvidence?.reviewerIdentity || null,
                    receiptReviewerIdentity: state.reviewerIdentity,
                    receiptIdentityCurrent: state.receiptContractCurrent === true,
                    contextReviewerIdentity: state.contextReviewerIdentity,
                    receivingGateCanResolveCurrentAttempt: false
                })
                : null;
            const correctionRestartRecovery = state.failureKind === 'review-correction-full-review-required'
                || state.failureKind === 'review-correction-wait-original-reviewer'
                || state.failureKind === 'review-correction-transport-selection-required'
                || (state.failureKind === 'review-validation-rejected'
                    && (!reviewerResultRecoveryIdentity?.ready || Boolean(state.reviewOutputCorrectionArtifactPath)));
            // A restart supersedes only a package an authenticated event records. Evidence-only recovery keeps the
            // rejected context, so an unrecorded package needs the ordinary restart, which rebuilds that context.
            const unrecordedCorrectionPackage = correctionRestartRecovery
                && Boolean(state.reviewOutputCorrectionArtifactPath)
                && state.reviewOutputCorrectionPackageRecorded !== true;
            const correctionEvidenceOnlyRestart = correctionRestartRecovery && !unrecordedCorrectionPackage;
            // Only a package whose current bytes no authenticated correction event records needs a reset: a review
            // restart cannot supersede it. A recorded package whose bound evidence drifted takes the restart route.
            if (state.failureKind === 'review-correction-full-review-required'
                && state.reviewOutputCorrectionArtifactPath && !state.reviewOutputCorrectionState
                && state.reviewOutputCorrectionPackageRecorded !== true) {
                return {
                    status: 'BLOCKED', nextGate: 'task-reset',
                    decision: 'operator',
                    title: 'Ask the operator to reset the task after corrupt review-output correction evidence.',
                    reason: `The review-output correction package is corrupt or unauthenticated: ${state.reviewOutputCorrectionArtifactPath}. `
                        + 'Preserve the rejected output, correction package and diagnostics for audit. Ask the operator to enable and perform audited task-reset, '
                        + 'then enter the task again for fresh ordered reviews. A review-only or coherent restart cannot recover this corrupt package; do not reconstruct it.',
                    commands: []
                };
            }
            if (state.failureKind === 'review-correction-full-review-required' && !state.reviewOutputCorrectionArtifactPath) {
                // A review-only restart cannot supersede a rejection whose authenticated correction package is lost.
                // A fresh coherent boundary creates ordered contexts without reconstructing that missing authority.
                return {
                    status: 'BLOCKED', nextGate: 'restart-coherent-cycle',
                    title: `Restart ordered reviews after losing the '${reviewType}' correction package.`,
                    reason: `${state.failureReason || 'The authenticated review-output correction package is missing.'} `
                        + 'Preserve the rejected output and diagnostics. Run restart-coherent-cycle for fresh ordered reviews; '
                        + 'do not reconstruct the missing correction package or repeat a review-only restart against the same rejected context.',
                    commands: [buildCommand('Restart coherent cycle', buildCoherentCycleRestartCommand(
                        repoRoot, taskId, preflightCommandPath, taskModePath, null, null,
                        { requiresOperatorConfirmation: taskMode?.orchestrator_work === true || taskMode?.workflow_config_work === true }
                    ))]
                };
            }
            const failedReviewRoute = resolveFailedReviewRemediationRoute({
                taskId,
                reviewType,
                verdictToken: state.verdictToken || state.failToken || 'FAILED',
                failureKind: state.failureKind,
                failureReason: state.failureReason,
                currentReviewRecordedEvidenceCurrent,
                focusedIntermediateEvidence,
                currentReviewContextPrepared,
                scopedDiffReadiness,
                reviewerReadinessChain,
                reviewContextChain,
                downstreamReviewTypes,
                reviewerResultRecoveryIdentity,
                launchArtifactState: currentReviewerLaunchArtifactEvidence?.state || 'missing_or_invalid',
                correctionHandoff: state.reviewOutputCorrectionHandoff,
                commands: {
                    restartReviewCycle: buildCommand(
                        state.failureKind === 'missing-focused-validation-evidence'
                            ? 'Restart review cycle after focused validation evidence'
                            : state.failureKind === 'missing-validation-evidence'
                            ? 'Restart review cycle after manual-validation evidence refresh'
                            : 'Restart review cycle for reviewer launch retry',
                        buildRestartReviewCycleCommand(
                            repoRoot,
                            cliPrefix,
                            taskId,
                            taskIntent,
                            preflightCommandPath,
                            taskModePath,
                            resolveIgnoredRemediationCommandChangedFiles({
                                repoRoot,
                                taskId,
                                reviewArtifactPaths: [state.artifactPath],
                                taskMode
                            }),
                            {
                                includeChangedFileScope:
                                    !correctionEvidenceOnlyRestart
                                    && state.failureKind !== 'missing-focused-validation-evidence'
                                    && state.failureKind !== 'missing-validation-evidence',
                                reviewType,
                                reviewEvidenceOnly: correctionEvidenceOnlyRestart
                            }
                        )
                    ),
                    rerunNavigator: buildCommand(
                        'Rerun navigator after fixing implementation',
                        navigatorCommand
                    ),
                    compileGate: buildCommand(
                        'Run compile gate to refresh validation evidence',
                        buildCompileGateCommand(
                            repoRoot,
                            cliPrefix,
                            taskId,
                            preflightCommandPath,
                            taskModePath,
                            rulePackCommandPath
                        )
                    ),
                    buildScopedDiff: buildCommand(
                        'Build scoped diff',
                        buildScopedDiffCommand({
                            cliPrefix,
                            reviewType,
                            preflightCommandPath,
                            outputPath: toRepoDisplayPath(repoRoot, scopedDiffOutputPath),
                            metadataPath: toRepoDisplayPath(repoRoot, scopedDiffMetadataPath)
                        })
                    ),
                    buildReviewContext: buildCommand(
                        'Build review context',
                        buildReviewContextCommand(
                            repoRoot,
                            cliPrefix,
                            taskId,
                            reviewType,
                            reviewDepth,
                            preflightCommandPath,
                            taskModePath,
                            requiredFocusedTestPath
                        )
                    ),
                    recordCorrectionInvocation: buildCommand(
                        'After launching the correction-only reviewer, attest its provider invocation',
                        buildRecordReviewOutputCorrectionInvocationCommand(
                            repoRoot,
                            cliPrefix,
                            taskId,
                            reviewType,
                            state.reviewOutputCorrectionArtifactPath || state.artifactPath,
                            state.reviewOutputCorrectionArtifactPath
                                ? readReviewArtifactFileSha256(state.reviewOutputCorrectionArtifactPath)
                                    || '<persisted correction input sha256>'
                                : '<persisted correction input sha256>',
                            taskModePath,
                            state.reviewOutputCorrectionLaunchState === 'delegation_started'
                                ? {
                                    producerIdentity: state.reviewOutputCorrectionProducerIdentity,
                                    providerInvocationId: state.reviewOutputCorrectionProviderInvocationId,
                                    attestationSource: state.reviewOutputCorrectionAttestationSource
                                }
                                : undefined
                        )
                    ),
                    recordCorrectionTransport: buildCommand(
                        'Record fail-closed provider-controller session unavailability',
                        buildRecordReviewOutputCorrectionTransportCommand({
                            repoRoot,
                            cliPrefix,
                            taskId,
                            reviewType,
                            correctionArtifactPath:
                                state.reviewOutputCorrectionArtifactPath || state.artifactPath,
                            reviewerIdentity:
                                state.reviewOutputCorrectionReviewerIdentity
                                || (
                                    reviewerResultRecoveryIdentity?.ready
                                        ? reviewerResultRecoveryIdentity.reviewerIdentity
                                        : null
                                )
                                || state.contextReviewerIdentity
                                || '<agent:original-reviewer-id>',
                            providerInvocationId:
                                state.reviewOutputCorrectionOriginalProviderInvocationId
                                || '<original-provider-invocation-id>',
                            taskModePath
                        })
                    ),
                    recordResult: buildCommand(
                        'Record corrected delegated review result',
                        buildRecordReviewResultCommand(
                            repoRoot,
                            cliPrefix,
                            taskId,
                            reviewType,
                            reviewerResultRecoveryIdentity?.ready
                                ? reviewerResultRecoveryIdentity.reviewerIdentity
                                : null,
                            preflightCommandPath,
                            taskModePath,
                            null
                        )
                    )
                }
            });
            if (unrecordedCorrectionPackage && failedReviewRoute?.nextGate === 'restart-review-cycle') {
                return {
                    ...failedReviewRoute,
                    reason: `${failedReviewRoute.reason} ${describeOrdinaryRestartFallback(
                        'no authenticated correction event records this correction package, so a restart cannot supersede it'
                    )}`
                };
            }
            return finalizeReviewEvidenceOnlyRestartRoute(failedReviewRoute, () => buildEvidenceOnlyRestartOptions(taskIntent));
        };
        const resolveContextPreparationRoute = (): NextStepDecisionRoutePayload | null => {
            const recordedContextSha256 = contextRecoveryPins.get(reviewType);
            const pinnedContextChanged = Boolean(state && recordedContextSha256
                && (!state.receiptExists || state.receiptReviewContextSha256 === recordedContextSha256)
                && readReviewArtifactFileSha256(state.contextPath) !== recordedContextSha256);
            // The old context may still parse and satisfy the shape contract after being changed. Once a restart
            // invalidates its lane, do not mistake that old file for preparation of the fresh reviewer.
            const restartAlreadyInvalidatedLane = Boolean(state && currentReviewContextPrepared
                && (!state.receiptExists || !state.receiptContractCurrent) && !recordedContextSha256 && summary.integrity_status === 'PASS'
                && collectUnpassedRestartInvalidatedReviewTypes({ reviewsRoot, taskId, requiredReviewTypes }).includes(reviewType));
            if (state && (state.receiptExists || contextAttemptsPrepared.has(reviewType)) && currentReviewContextPrepared
                && (!state.contextExists || state.violations.includes('review context artifact is invalid JSON') || pinnedContextChanged)) {
                // An evidence-only restart already invalidated this lane. Its old receipt and preparation event
                // are not a second loss: let the ordinary context builder prepare the new attempt.
                if (!restartAlreadyInvalidatedLane) {
                    const finished = findFinishedReviewToRecord(reviewType);
                    if (finished) return {
                        status: 'BLOCKED', nextGate: 'record-review-result',
                        title: `Record the finished '${finished.reviewType}' review before recovering '${reviewType}'.`,
                        reason: `The '${finished.reviewType}' reviewer finished on its authenticated reviewed tree. `
                            + `Record that result before recovering the lost '${reviewType}' context.`,
                        commands: [buildCommand('Record the finished review', finished.command)]
                    };
                    const taskIntent = restartTaskIntent;
                    return finalizeReviewEvidenceOnlyRestartRoute({
                        status: 'BLOCKED', nextGate: 'restart-review-cycle',
                        title: `Recover the lost '${reviewType}' review context.`,
                        reason: `The authenticated '${reviewType}' context is missing or corrupt and no verified copy is available. `
                            + 'The review cannot be authenticated without that context.',
                        commands: [buildCommand('Recover review evidence', buildRestartReviewCycleCommand(
                            repoRoot, cliPrefix, taskId, taskIntent, preflightCommandPath, taskModePath, [],
                            { includeChangedFileScope: false, reviewType, reviewEvidenceOnly: true }
                        ))]
                    }, () => buildEvidenceOnlyRestartOptions(taskIntent));
                }
            }
            const reviewContextChain = buildReviewGateChainStatusSummary({
                repoRoot,
                eventsRoot,
                taskId,
                reviewType,
                edgeId: 'compile-to-review-context',
                reason: `latest compile evidence is current before '${reviewType}' review-context preparation`,
                preflightPath: preflightCommandPath,
                reviewContextPath: state?.contextPath ? toRepoDisplayPath(repoRoot, state.contextPath) : undefined,
                depth: reviewDepth
            });
            const contextDetails = state?.violations
                .filter((violation) => violation.includes('review context'))
                .join(' ');
            const buildContextCommand = buildCommand(
                'Build review context',
                buildReviewContextCommand(repoRoot, cliPrefix, taskId, reviewType, reviewDepth, preflightCommandPath, taskModePath)
            );
            const preparationRoute = resolveReviewLaunchableLanePreparationRoute({
                reviewPolicyMode: reviewPolicy.mode,
                reviewType,
                dependencies: [],
                dependencyDetails: '',
                reviewerReadinessChain,
                reviewContextChain,
                scopedDiffReadiness,
                stateExists: Boolean(state),
                contextExists: Boolean(state?.contextExists && !restartAlreadyInvalidatedLane),
                contextCurrent: Boolean(state?.contextCurrent && !restartAlreadyInvalidatedLane
                    && !(pinnedContextChanged && !state.receiptExists)),
                contextDetailsSuffix: contextDetails ? ` ${contextDetails}` : '',
                commands: {
                    finishUpstreamReview: buildCommand(
                        'Finish upstream review first',
                        navigatorCommand
                    ),
                    buildScopedDiff: buildCommand(
                        'Build scoped diff',
                        buildScopedDiffCommand({
                            cliPrefix,
                            reviewType,
                            preflightCommandPath,
                            outputPath: toRepoDisplayPath(repoRoot, scopedDiffOutputPath),
                            metadataPath: toRepoDisplayPath(repoRoot, scopedDiffMetadataPath)
                        })
                    ),
                    buildReviewContext: buildContextCommand
                }
            });
            const contextRoute = resolveContextPreparationLifecycleRoute({
                contextReady: Boolean(state?.contextExists && state.contextCurrent && !restartAlreadyInvalidatedLane
                    && !(pinnedContextChanged && !state.receiptExists)),
                reviewType,
                reviewerReadinessChain,
                reviewContextChain,
                preparationRoute,
                buildReviewContextCommand: buildContextCommand
            });
            if (contextRoute?.nextGate !== 'build-review-context' || !preflight) {
                return contextRoute;
            }
            // Never offer a context build that its persisted remediation authority refuses: for the same state
            // it fails again. A fresh coherent cycle rebuilds the classification and contexts instead.
            const remediationAuthorityRefusal = readPersistedRemediationReviewContextRefusal({
                repoRoot, taskId, reviewType, preflightPath, preflightPayload: preflight,
                reviewContextPath: state?.contextPath || path.join(reviewsRoot, `${taskId}-${reviewType}-review-context.json`),
                timelinePath: taskEventsPath
            });
            if (!remediationAuthorityRefusal) {
                return contextRoute;
            }
            return {
                status: 'BLOCKED',
                nextGate: 'restart-coherent-cycle',
                title: `Restart the coherent cycle: the '${reviewType}' review context cannot be built for this state.`,
                reason: `build-review-context refuses the '${reviewType}' lane: ${remediationAuthorityRefusal} `
                    + 'Running it again fails the same way until the authenticated remediation state changes. '
                    + 'Restart the coherent cycle to rebuild classification and review contexts from the current workspace; '
                    + 'if that is not wanted, report this refusal to the operator.',
                commands: [buildCommand('Restart coherent cycle', startupEvidenceRestartCommand(reviewGateAlreadyPassed))]
            };
        };
        const resolveDelegatedReadinessDecisionRoute = (): NextStepDecisionRoutePayload | null => {
            if (!state || !state.contextExists || !state.contextCurrent) {
                return null;
            }
        const contextReviewerIdentity = state.contextReviewerIdentity || '';
        const providerLaunchTargetSummary = buildProviderNativeReviewerLaunchTargetSummary(taskMode);
        const routingCurrent = (
            contextReviewerIdentity.startsWith('agent:')
            && timelineHasDelegatedReviewRoutingAfterCompile(eventsRoot, taskId, reviewType, contextReviewerIdentity)
        );
        const launchArtifactEvidence = currentReviewerLaunchArtifactEvidence
            || getCurrentReviewerLaunchArtifactEvidenceForInvocation(repoRoot, eventsRoot, taskId, state);
        const reviewerIdentityBinding = resolveDelegatedReviewerIdentityBinding({
            contextReviewerIdentity,
            launchArtifactState: launchArtifactEvidence.state,
            launchReviewerIdentity: launchArtifactEvidence.reviewerIdentity
        });
        const delegatedReviewerIdentity = reviewerIdentityBinding.delegatedReviewerIdentity;
        const reviewerIdentity = reviewerIdentityBinding.reviewerIdentity;
        const routingReviewerIdentity = null;
        const defaultLaunchArtifactPath = buildDefaultReviewScratchCommandPath(
            repoRoot,
            taskId,
            reviewType,
            'reviewer-launch.json'
        );
        const currentLaunchArtifactPath = launchArtifactEvidence.path
            ? toRepoDisplayPath(repoRoot, launchArtifactEvidence.path)
            : defaultLaunchArtifactPath;
        const reviewRoutingChain = buildReviewGateChainStatusSummary({
            repoRoot,
            eventsRoot,
            taskId,
            reviewType,
            edgeId: 'review-context-to-routing',
            reason: `current '${reviewType}' review context is ready for routing before reviewer launch preparation`,
            preflightPath: preflightCommandPath,
            reviewContextPath: state.contextPath ? toRepoDisplayPath(repoRoot, state.contextPath) : undefined,
            depth: reviewDepth
        });
        const launchPreparationChain = buildReviewGateChainStatusSummary({
            repoRoot,
            eventsRoot,
            taskId,
            reviewType,
            edgeId: 'review-routing-to-launch-prepared',
            reason: `current '${reviewType}' routing telemetry is ready before reviewer launch preparation`,
            preflightPath: preflightCommandPath,
            reviewContextPath: state.contextPath ? toRepoDisplayPath(repoRoot, state.contextPath) : undefined,
            depth: reviewDepth
        });
        const launchCompletionChain = buildReviewGateChainStatusSummary({
            repoRoot,
            eventsRoot,
            taskId,
            reviewType,
            edgeId: 'review-launch-prepared-to-launch-completed',
            reason: `prepared '${reviewType}' launch metadata is ready to be completed with provider-owned invocation evidence`,
            preflightPath: preflightCommandPath,
            reviewContextPath: state.contextPath ? toRepoDisplayPath(repoRoot, state.contextPath) : undefined,
            depth: reviewDepth
        });
        const reviewInvocationChain = buildReviewGateChainStatusSummary({
            repoRoot,
            eventsRoot,
            taskId,
            reviewType,
            edgeId: 'review-launch-completed-to-invocation',
            reason: `completed '${reviewType}' launch evidence is ready for invocation attestation before review output materialization`,
            preflightPath: preflightCommandPath,
            reviewContextPath: state.contextPath ? toRepoDisplayPath(repoRoot, state.contextPath) : undefined,
            depth: reviewDepth
        });
        const reviewResultChain = buildReviewGateChainStatusSummary({
            repoRoot,
            eventsRoot,
            taskId,
            reviewType,
            edgeId: 'review-invocation-to-result',
            reason: `current '${reviewType}' invocation attestation is ready before review result materialization`,
            preflightPath: preflightCommandPath,
            reviewContextPath: state.contextPath ? toRepoDisplayPath(repoRoot, state.contextPath) : undefined,
            depth: reviewDepth
        });
        const acceptedVerdictTokens = formatAcceptedReviewVerdictTokens(
            buildReviewVerdictTokenSet(reviewType, state.passToken || null, state.failToken || null)
        );
        const stateViolations = state.violations.length > 0
            ? state.violations.join('; ')
            : 'review artifact or receipt is missing';
        const reviewCycleTaskIntent = restartTaskIntent;
        const recoverPublicationSha256 = launchArtifactEvidence.state === 'delegation_start_recovery'
            || launchArtifactEvidence.state === 'completion_recovery' ? launchArtifactEvidence.sha256 : null;
        const recoverFailedLaunchCommand = buildCommand(
            'Restart/supersede failed delegated reviewer launch',
            buildRestartReviewCycleCommand(
                repoRoot,
                cliPrefix,
                taskId,
                reviewCycleTaskIntent,
                preflightCommandPath,
                taskModePath,
                [],
                {
                    includeChangedFileScope: false,
                    reviewType,
                    reviewEvidenceOnly: true
                }
            )
        );
        const delegatedReadinessRoute = resolveDelegatedReadinessLifecycleRoute({
            contextReady: true,
            contextReviewerIdentity,
            recordedReviewerIdentity: state.reviewerIdentity || '',
            launchArtifactState: launchArtifactEvidence.state,
            identityBinding: reviewerIdentityBinding,
            launchInputArtifactPath: launchArtifactEvidence.launchInputArtifactPath,
            launchInputArtifactSha256: launchArtifactEvidence.launchInputArtifactSha256,
            decision: {
                reviewType,
                currentReviewReuseRecorded,
                currentReviewEvidenceSatisfied,
                currentReviewContextInvocationAttested,
                routingCurrent,
                artifactExists: state.artifactExists,
                receiptExists: state.receiptExists,
                reviewFailed: state.failed,
                stateReady: state.ready,
                recordedAttemptIsCurrent: state.reviewerProvenance?.attestation_type === 'reviewer_invocation_attestation'
                    && state.reviewerProvenance.reviewer_launch_artifact_sha256 === currentReviewerLaunchArtifactEvidence?.sha256,
                stateViolationsText: stateViolations,
                launchOutputOlderThanPrepared: launchArtifactEvidence.state === 'launched'
                    && isCompletedLaunchOutputOlderThanPrepared(launchArtifactEvidence.path, readDependencyTimelineEvents(taskEventsPath, { fromSnapshot: true })),
                launchArtifactOrphanedReason: launchArtifactEvidence.orphanedReason,
                providerLaunchTargetSummary,
                reviewerReadinessChain,
                reviewRoutingChain,
                launchPreparationChain,
                launchCompletionChain,
                reviewInvocationChain,
                reviewResultChain,
                acceptedVerdictTokens,
                hiddenTimingTrustRemediation: getHiddenReviewTimingTrustRemediation(eventsRoot, taskId, state),
                reusedExistingReview: state.reusedExistingReview,
                instructions: {
                opaqueHandoff: REVIEW_CONTEXT_OPAQUE_HANDOFF_INSTRUCTION,
                freshContextLaunch: REVIEWER_FRESH_CONTEXT_LAUNCH_INSTRUCTION,
                sessionReuseBoundary: REVIEWER_SESSION_REUSE_BOUNDARY_INSTRUCTION,
                realSubagentOrStop: REVIEWER_REAL_SUBAGENT_OR_STOP_INSTRUCTION,
                cleanupAfterReceipt: REVIEWER_CLEANUP_AFTER_RECEIPT_INSTRUCTION
                },
                commands: {
                recordRouting: buildCommand(
                    'Record fresh delegated review routing',
                    buildReviewRoutingCommand(repoRoot, cliPrefix, taskId, reviewType, routingReviewerIdentity, taskModePath)
                ),
                prepareLaunch: buildCommand(
                    'Prepare delegated reviewer launch metadata',
                    buildPrepareReviewerLaunchCommand(
                        repoRoot,
                        cliPrefix,
                        taskId,
                        reviewType,
                        routingReviewerIdentity,
                        defaultLaunchArtifactPath,
                        taskModePath
                    )
                ),
                recordDelegationStartedChoices: [
                    buildCommand(
                        'Record delegated reviewer start from reviewer-facing launch artifact',
                        buildRecordReviewerDelegationStartedCommand({
                            cliPrefix,
                            taskId,
                            reviewType,
                            reviewerIdentity: delegatedReviewerIdentity,
                            launchArtifactPath: currentLaunchArtifactPath,
                            launchInputMode: 'launch_artifact_path',
                            launchInputArtifactPath: launchArtifactEvidence.launchInputArtifactPath,
                            launchInputSha256: launchArtifactEvidence.launchInputArtifactSha256,
                            providerInvocationId: launchArtifactEvidence.providerInvocationId,
                            controllerInvocationId: launchArtifactEvidence.controllerInvocationId,
                            attestationSource: launchArtifactEvidence.attestationSource
                        })
                    ),
                    buildCommand(
                        'Record delegated reviewer start from exact copy-paste prompt',
                        buildRecordReviewerDelegationStartedCommand({
                            cliPrefix,
                            taskId,
                            reviewType,
                            reviewerIdentity: delegatedReviewerIdentity,
                            launchArtifactPath: currentLaunchArtifactPath,
                            launchInputMode: 'copy_paste_prompt',
                            launchInputSha256:
                                launchArtifactEvidence.copyPasteReviewerLaunchPromptSha256,
                            providerInvocationId: launchArtifactEvidence.providerInvocationId,
                            controllerInvocationId: launchArtifactEvidence.controllerInvocationId,
                            attestationSource: launchArtifactEvidence.attestationSource
                        })
                    )
                ],
                recordDelegationStarted: buildCommand(
                    'Record delegated reviewer start',
                    launchArtifactEvidence.launchInputMode
                        ? buildRecordReviewerDelegationStartedCommand({
                            cliPrefix,
                            taskId,
                            reviewType,
                            reviewerIdentity: delegatedReviewerIdentity,
                            launchArtifactPath: currentLaunchArtifactPath,
                            launchInputMode: launchArtifactEvidence.launchInputMode,
                            launchInputArtifactPath: launchArtifactEvidence.launchInputArtifactPath,
                            launchInputSha256: launchArtifactEvidence.launchInputSha256,
                            providerInvocationId: launchArtifactEvidence.providerInvocationId,
                            controllerInvocationId: launchArtifactEvidence.controllerInvocationId,
                            attestationSource: launchArtifactEvidence.attestationSource,
                            recoverPublicationSha256
                        })
                        : navigatorCommand
                ),
                completeLaunch: buildCommand(
                    'Complete delegated reviewer launch metadata',
                    launchArtifactEvidence.launchInputMode
                        ? buildCompleteReviewerLaunchCommand({
                            cliPrefix,
                            taskId,
                            reviewType,
                            reviewerIdentity: delegatedReviewerIdentity,
                            launchArtifactPath: currentLaunchArtifactPath,
                            launchInputMode: launchArtifactEvidence.launchInputMode,
                            launchInputArtifactPath: launchArtifactEvidence.launchInputArtifactPath,
                            launchInputSha256: launchArtifactEvidence.launchInputSha256,
                            providerInvocationId: launchArtifactEvidence.providerInvocationId,
                            controllerInvocationId: launchArtifactEvidence.controllerInvocationId,
                            attestationSource: launchArtifactEvidence.attestationSource,
                            recordInvocation: true,
                            recoverPublicationSha256
                        })
                        : navigatorCommand
                ),
                recoverOrphanedLaunch: buildCommand(
                    'Restart/supersede orphaned delegated reviewer launch',
                    buildRestartReviewCycleCommand(
                        repoRoot,
                        cliPrefix,
                        taskId,
                        reviewCycleTaskIntent,
                        preflightCommandPath,
                        taskModePath,
                        [],
                        {
                            includeChangedFileScope: false,
                            reviewType,
                            reviewEvidenceOnly: true
                        }
                    )
                ),
                recoverFailedLaunch: recoverFailedLaunchCommand,
                recordInvocation: buildCommand(
                    'Record delegated reviewer launch attestation',
                    buildRecordReviewerInvocationCommand(
                        repoRoot,
                        cliPrefix,
                        taskId,
                        reviewType,
                        reviewerIdentity,
                        currentLaunchArtifactPath,
                        taskModePath
                    )
                ),
                recordResult: buildCommand(
                    launchArtifactEvidence.reviewOutputPath
                        ? 'Record delegated review output file, then close reviewer'
                        : 'Pipe delegated review output into stdin, then close reviewer',
                    buildRecordReviewResultCommand(
                        repoRoot,
                        cliPrefix,
                        taskId,
                        reviewType,
                        reviewerIdentity,
                        preflightCommandPath,
                        taskModePath,
                        launchArtifactEvidence.reviewOutputPath
                    )
                )
                }
            }
        });
        // Never name a launch gate that refused this context's reviewer handoff inputs and would refuse again.
        const routedLaunchGate = delegatedReadinessRoute?.nextGate || '';
        const handoffInputRefusal = findRecordedReviewerHandoffInputRefusal({
            repoRoot, eventsRoot, taskId, reviewType, contextPath: state.contextPath, gateName: routedLaunchGate,
            dependencyOptions: preflight ? { preflightPath, preflightPayload: preflight, taskModePath } : undefined
        });
        if (handoffInputRefusal && typeof handoffInputRefusal !== 'string') {
            const upstreamReviewType = handoffInputRefusal.upstreamReviewType;
            return finalizeReviewEvidenceOnlyRestartRoute({
                status: 'BLOCKED' as const,
                nextGate: 'restart-review-cycle',
                title: `Recover lost '${upstreamReviewType}' reviewer evidence.`,
                reason: `${handoffInputRefusal.refusal} The upstream launch validator still refuses this evidence. `
                    + `Repeat only the '${upstreamReviewType}' review whose evidence was lost.`,
                commands: [buildCommand('Recover upstream review evidence', buildRestartReviewCycleCommand(
                    repoRoot, cliPrefix, taskId, reviewCycleTaskIntent, preflightCommandPath, taskModePath, [],
                    { includeChangedFileScope: false, reviewType: upstreamReviewType, reviewEvidenceOnly: true }
                ))]
            }, () => buildEvidenceOnlyRestartOptions(reviewCycleTaskIntent, upstreamReviewType));
        }
        return finalizeReviewEvidenceOnlyRestartRoute(
            handoffInputRefusal && REVIEWER_HANDOFF_INPUT_ATTEMPT_GATES.includes(routedLaunchGate)
                ? resolveReviewerHandoffInputAttemptRecoveryLifecycleRoute({
                    reviewType,
                    refusedGate: routedLaunchGate,
                    refusal: handoffInputRefusal,
                    reviewerReadinessChain,
                    recoverFailedLaunchCommand
                })
                : handoffInputRefusal
                ? resolveReviewerHandoffInputRebuildLifecycleRoute({
                    reviewType,
                    refusedGate: routedLaunchGate,
                    refusal: handoffInputRefusal,
                    reviewerReadinessChain,
                    buildReviewContextCommand: buildCommand(
                        'Rebuild review context',
                        buildReviewContextCommand(repoRoot, cliPrefix, taskId, reviewType, reviewDepth, preflightCommandPath, taskModePath)
                    )
                })
                : delegatedReadinessRoute,
            () => buildEvidenceOnlyRestartOptions(reviewCycleTaskIntent)
        );
        };
        const activeReviewLifecycleDecisionRoute = resolveActiveReviewLifecycleDecisionRoute({
            resolveFindingsFollowUpRoute,
            resolveCurrentCycleReuseRoute: resolveCurrentCycleReuseDecisionRoute,
            resolveDependencyPreparationRoute,
            resolveStrictSequentialUpstreamReuseRoute:
                resolveStrictSequentialUpstreamReuseDecisionRoute,
            resolveFailedReviewRemediationRoute: resolveFailedReviewDecisionRoute,
            resolveContextPreparationRoute,
            resolveDelegatedReadinessRoute: resolveDelegatedReadinessDecisionRoute
        });
        const selectedActiveReviewDecision = selectProjectedDecisionRoute(
            'active-review',
            state?.failed ? 'failed-review' : 'normal',
            activeReviewLifecycleDecisionRoute
        );
        if (selectedActiveReviewDecision) {
            const semanticResumePrefix = semanticResumeReusable
                ? `${semanticCycleResume.reason} Accepted unchanged review lanes: ${
                    semanticCycleResume.accepted_review_types.join(', ') || 'none'
                }. `
                : '';
            return buildDecisionRouteResult({
                ...selectedActiveReviewDecision,
                reason: semanticResumePrefix + selectedActiveReviewDecision.reason
            });
        }
    }
    if (!reviewLaunchPlan.next_review_type) {
        const completedReviewPhaseDecision = selectProjectedDecisionRoute(
            'active-review',
            'normal',
            null
        );
        if (completedReviewPhaseDecision) {
            throw new Error('Completed review phase must not produce an active-review route.');
        }
    }

    const closeoutProjectMemoryEvidence = readProjectMemoryEvidence();
    const recordedProjectMemoryStatus = readRecordedProjectMemoryStatus();
    const docImpactCommandPlan = buildDocImpactCommandPlan(
        cliPrefix,
        taskId,
        preflightCommandPath,
        preflight,
        repoRoot,
        effectivePreflightWorkspaceReadiness.acceptedDocsOnlyDeltaFiles || [],
        recordedProjectMemoryStatus
    );
    const docImpactEvidenceConflicts = readDocImpactEvidenceConflicts();
    const postReviewLifecycleDecisionRoute = resolvePostReviewLifecycleDecisionRouteFromState({
        repoRoot,
        eventsRoot,
        reviewsRoot,
        taskId,
        cliPrefix,
        preflight,
        preflightPath,
        preflightCommandPath,
        rulePackCommandPath,
        preflightSha256,
        taskMode,
        taskModePath,
        reviewGateAlreadyPassed,
        requiredReviewTypes,
        requiredReviews: summary.required_reviews,
        reviewPolicyMode: reviewPolicy.mode,
        reviewStates,
        closeoutState: {
            requiredReviewsGatePassed: isGatePassed(summary, 'required-reviews-check'),
            zeroDiffNoReviewCloseout: hasZeroDiffNoReviewableScopeSuppression(preflight, requiredReviewTypes),
            docImpactGatePassed: isGatePassed(summary, 'doc-impact-gate'),
            docImpactEvidenceConflicts,
            docImpactRequiresProjectMemoryBeforeAssessment:
                docImpactCommandPlan.requiresProjectMemoryBeforeAssessment,
            docImpactCompatibilityHint: buildDocImpactCompatibilityHint(),
            docImpactCommand: docImpactCommandPlan.command,
            fullSuiteEnabled: fullSuiteConfig.enabled,
            fullSuiteGatePassed,
            fullSuiteTimeoutBlockerResolvedByRepairTask: fullSuiteTimeoutBlockerExhausted && fullSuiteTimeoutRepairTaskMaterialized,
            fullSuiteNotRequiredForDocsOnly,
            fullSuitePlacement: fullSuiteConfig.placement,
            fullSuiteConfigPath: fullSuiteSummary.config_path,
            fullSuiteCommandText: fullSuiteConfig.command,
            fullSuiteInterruptedRunRoute: fullSuiteConfig.placement === 'before_completion' ? buildInterruptedRunRecoveryRoute(fullSuiteMarkerRouting,
                'Recover interrupted task test validation run before completion.', 'Resume closeout after recovering the run marker.') : null,
            // A scope that needs no task test (docs-only, or an empty diff closed by an audited no-op) has nothing to select.
            fullSuiteTestSelectionRoute: !fullSuiteSelectionRequired ? null
                : resolveTestSelectionRoute(selectionRouteOptions) ?? resolveOutOfScopeFullSuiteRoute(outOfScopeFailure)
                ?? (fullSuiteCurrentGateStatus === 'FAIL' ? resolveTaskTestFailureRoute(fullSuiteCommand, fullSuiteRepairTaskCommand,
                    selectionRouteOptions.testSelectionCommand, selectionRouteOptions.testSelectionDeclaration,
                    selectionRouteOptions.testSelectionMappingRequired) : null),
            fullSuiteTimeoutForecastLine,
            fullSuiteCommand,
            projectMemoryRequired: closeoutProjectMemoryEvidence.required,
            projectMemoryEvidenceCurrent: isProjectMemoryEvidenceCurrentForCloseout({
                eventsRoot,
                taskId,
                docImpactPath,
                evidenceCurrent: closeoutProjectMemoryEvidence.evidence_status === 'CURRENT',
                fullSuiteValidationEnabled: fullSuiteConfig.enabled,
                timelineSnapshot: closeoutTimelineSnapshot
            }),
            projectMemoryVisibleSummaryLine: closeoutProjectMemoryEvidence.visible_summary_line,
            projectMemoryAffectedMemoryFiles: closeoutProjectMemoryEvidence.affected_memory_files,
            projectMemoryViolations: closeoutProjectMemoryEvidence.violations,
            projectMemoryCommand: buildProjectMemoryImpactCommand(cliPrefix, taskId, preflightCommandPath, readProjectMemorySummary()),
            projectMemoryReviewHint: () => {
                const projectMemory = readProjectMemorySummary();
                // Only the suggested --confirm-updated command needs review guidance.
                if (projectMemory.update_needed !== true || projectMemory.affected_memory_files.length === 0
                    || projectMemory.command_update_inference_error) return '';
                return buildProjectMemoryReviewHint({
                    repoRoot,
                    affectedMemoryFiles: projectMemory.affected_memory_files,
                    updatedMemoryFiles: projectMemory.command_updated_memory_files,
                    changedFiles: Array.isArray(preflight?.changed_files) ? preflight.changed_files.map(String) : []
                });
            },
            completionGatePassed: isGatePassed(summary, 'completion-gate'),
            completionCommand: buildCompletionGateCommand(repoRoot, cliPrefix, taskId, preflightCommandPath, taskModePath, rulePackCommandPath)
        }
    });
    const selectedPostReviewDecision = selectProjectedDecisionRoute(
        'post-review',
        'normal',
        postReviewLifecycleDecisionRoute
    );
    if (!selectedPostReviewDecision) {
        throw new Error('Post-review lifecycle decision route is required.');
    }
    const postReviewDecision = lostStartupEvidenceRoute(selectedPostReviewDecision);
    return buildRouteResult({
        ...resultBase,
        status: postReviewDecision.status,
        nextGate: postReviewDecision.nextGate,
        title: postReviewDecision.title,
        reason: postReviewDecision.reason + (postReviewDecision.status === 'DONE' ? ' ' + recordedOutOfScopeNotice(repoRoot, taskId) : ''),
        commands: postReviewDecision.commands,
        decision: postReviewDecision.decision
    });

    });
}

function hasCompletedEntryWithEmptyPlannedScope({
    repoRoot, taskId, taskEventsPath, taskMode, taskModePath
}: NextStepResolutionContext): boolean {
    if (taskMode?.task_id !== taskId || taskMode.status !== 'PASSED' || taskMode.outcome !== 'PASS'
        || taskMode.plan !== null || !Array.isArray(taskMode.planned_changed_files) || taskMode.planned_changed_files.length !== 0) return false;
    const canonicalTimeline = joinOrchestratorPath(repoRoot, path.join('runtime', 'task-events', `${taskId}.jsonl`));
    if (path.relative(canonicalTimeline, taskEventsPath) !== '') return false;
    const index = readInvocationVerifiedEventIndex(taskEventsPath, taskId);
    if (!index) return false;
    const entry = selectVerifiedEvents(index, ['TASK_MODE_ENTERED'], { normalized: true }).at(-1);
    if (entry?.actor !== 'gate' || entry.outcome !== 'PASS' || !entry.integrity || !isPlainRecord(entry.details)
        || typeof entry.details.artifact_path !== 'string'
        || path.relative(taskModePath, path.resolve(repoRoot, entry.details.artifact_path)) !== ''
        || entry.details.plan_guided !== false || entry.details.plan_path !== null || entry.details.plan_sha256 !== null
        || entry.details.planned_source_visibility_sha256 !== workspacePlannedFilesDigest(taskId, [])) return false;
    // Compare each type's last event; single-type views are shared, so no merged list is built per call.
    const last = (type: string) => selectVerifiedEvents(index, [type], { normalized: true }).at(-1);
    const completion = last('COMPLETION_GATE_PASSED');
    if (completion?.event_type !== 'COMPLETION_GATE_PASSED' || completion.actor !== 'gate'
        || completion.outcome !== 'PASS' || !completion.integrity) return false;
    const completionPosition = verifiedEventPosition(completion)!;
    return completionPosition > verifiedEventPosition(entry)! && ['COMPLETION_GATE_FAILED',
        'TASK_RESET', 'TASK_DISCARDED', 'PREFLIGHT_STARTED', 'PREFLIGHT_CLASSIFIED', 'COMPILE_GATE_PASSED', 'COMPILE_GATE_FAILED',
        'REVIEW_CYCLE_RESTARTED', 'COHERENT_CYCLE_RESTARTED'].every(type => {
        const later = last(type);
        return !later || verifiedEventPosition(later)! < completionPosition;
    });
}

function resolveNextStepWithEffectController(
    options: NextStepPresentationOptions,
    effects: NextStepEffectController
): NextStepResult {
    const repoRoot = path.resolve(options.repoRoot || '.');
    const taskId = assertValidTaskId(options.taskId);
    const eventsRoot = resolvePathInsideRepo(
        resolveEventsRoot(repoRoot, options.eventsRoot),
        repoRoot,
        { allowMissing: true }
    );
    if (!eventsRoot) {
        throw new Error('EventsRoot must resolve inside repo root without symlink or junction escape.');
    }
    const reviewsRoot = resolvePathInsideRepo(
        resolveReviewsRoot(repoRoot, options.reviewsRoot),
        repoRoot,
        { allowMissing: true }
    );
    if (!reviewsRoot) {
        throw new Error('ReviewsRoot must resolve inside repo root without symlink or junction escape.');
    }
    return withTaskTimelineReadSnapshot(eventsRoot, taskId, () => (
        withReviewArtifactReadBarrier(reviewsRoot, () => (
            withTaskIndexReadSnapshot(reviewsRoot, taskId, () => {
                // Share verified path resolution with inspection while keeping effect writes outside the observation.
                const context = withInvocationReadObservation(() => createNextStepResolutionContext({
                    ...options,
                    repoRoot,
                    taskId,
                    eventsRoot,
                    reviewsRoot
                }));
                // A completed entry can prove empty visibility directly from the verified timeline.
                // Restore other planned-source views from the task-mode artifact before binding the workspace.
                const workspaceSnapshotRequest = createDeferredWorkspaceSnapshotRequest(repoRoot, () => {
                    const emptyScopeEntrySha256 = context.taskMode && hasCompletedEntryWithEmptyPlannedScope(context)
                        ? readReviewArtifactFileSha256(context.taskModePath) : null;
                    if (emptyScopeEntrySha256) {
                        observeWorkspacePlannedFiles(repoRoot, taskId, [], '', emptyScopeEntrySha256);
                    } else if (context.taskMode) {
                        getTaskModeEvidence(repoRoot, taskId, context.taskModePath);
                    } else clearWorkspacePlannedFiles(repoRoot, taskId);
                });
                return withNextStepCommandWorkspaceReadSnapshot(() => resolveNextStepDecisionRoute(
                    context, effects, options.onCloseoutCandidate, workspaceSnapshotRequest), workspaceSnapshotRequest);
            })
        ))
    ));
}

function inspectNextStepEffects(options: NextStepPresentationOptions): {
    result: NextStepResult;
    plan: NextStepEffectPlan | null;
    refused: boolean;
} {
    const effects = createNextStepEffectPlanner();
    try {
        const result = withInvocationGitReadObservation(() => withInvocationReadObservation(() => withTaskQueueReadSnapshot(() => resolveNextStepWithEffectController(options, effects))));
        return { result, plan: effects.pendingPlan(), refused: false };
    } catch (error: unknown) {
        let cause: unknown = error;
        let commandFailure: GitCommandError | null = null;
        for (let depth = 0; depth < 8 && cause && typeof cause === 'object' && !types.isProxy(cause); depth++) {
            if (cause instanceof RetryableInvocationError) {
                return { result: buildObservationRefusal(options, cause, 'invocation'), plan: null, refused: true };
            }
            if (cause instanceof InvocationGitObservationError) {
                return { result: buildObservationRefusal(options, cause), plan: null, refused: true };
            }
            if (cause instanceof GitCommandError) commandFailure ??= cause;
            const descriptor = Object.getOwnPropertyDescriptor(cause, 'cause');
            cause = descriptor && 'value' in descriptor ? descriptor.value : null;
        }
        if (commandFailure) return { result: buildObservationRefusal(options, commandFailure), plan: null, refused: true };
        throw error;
    }
}

function buildObservationRefusal(options: NextStepPresentationOptions, error: Error, kind: 'git' | 'invocation' = 'git'): NextStepResult {
    const repoRoot = path.resolve(options.repoRoot || '.');
    const taskId = assertValidTaskId(options.taskId);
    const display = (value: string): string => value.replace(/\\/gu, '/');
    const cli = display(path.join(resolveBundleRootForNextStep(repoRoot), 'bin', 'garda.js'));
    const command = `node ${quoteCommandValue(cli)} next-step ${quoteCommandValue(taskId)} --repo-root ${quoteCommandValue(display(repoRoot))}`
        + (options.eventsRoot ? ` --events-root ${quoteCommandValue(display(options.eventsRoot))}` : '')
        + (options.reviewsRoot ? ` --reviews-root ${quoteCommandValue(display(options.reviewsRoot))}` : '')
        + (options.preflightPath ? ` --preflight-path ${quoteCommandValue(display(options.preflightPath))}` : '');
    const subject = kind === 'git' ? 'Git' : 'invocation';
    const unavailable = `Unavailable until ${subject} observations are authenticated.`;
    const result = buildResult({
        taskId, navigatorCommand: command, status: 'BLOCKED', nextGate: 'git-observation',
        title: kind === 'git' ? 'Retry the Git observation before continuing.' : 'Retry the workspace observation before continuing.',
        reason: `${error.message} Workspace authority and planned effects were not accepted. `
            + (kind === 'git' ? 'Resolve the reported Git problem or wait for repository inputs to stabilize, then retry next-step.'
                : 'Wait for repository inputs to stabilize, then retry next-step with a fresh inspection.'),
        commands: [buildCommand('Retry next-step', command)],
        missingArtifacts: [], presentArtifacts: [],
        fullSuite: { enabled: null, command: null, placement: null, config_path: null,
            config_source: 'unavailable_workflow_config', note: unavailable },
        review: {
            required_reviews: [], review_execution_policy_mode: LEGACY_REVIEW_EXECUTION_POLICY_MODE,
            review_execution_policy_source: 'workflow_config_fallback', review_finding_policy_id: 'unavailable',
            review_finding_policy_source: kind === 'git' ? 'unavailable_git_observation' : 'unavailable_invocation_observation',
            review_finding_policy_actions: { critical: 'unavailable', high: 'unavailable', medium: 'unavailable',
                low: 'unavailable', residual_risk: 'unavailable' },
            launchable_review_types: [], blocked_review_lanes: [], failed_review_type: null,
            next_review_type: null, blocked_review_dependencies: [], ordinary_doc_review_skips: [],
            trust: null, trust_note: unavailable
        },
        auditStatus: 'INCOMPLETE', profile: null, warnings: [unavailable]
    });
    return kind === 'invocation' ? { ...result, retryable: true } : result;
}

export function resolveNextStep(options: NextStepPresentationOptions): NextStepResult {
    return withNextStepMeasurement(() => {
    return inspectNextStepEffects(options).result;

    });
}

export function executeNextStepEffects(
    options: NextStepPresentationOptions,
    expectedPlanSha256: string
): NextStepResult {
    const inspected = inspectNextStepEffects(options);
    if (inspected.refused) return inspected.result;
    assertNextStepEffectPlanHash(inspected.plan, expectedPlanSha256);
    const deferred: Array<() => unknown> = [];
    const effects = createNextStepEffectExecutor(inspected.plan, deferred);
    const result = resolveNextStepWithEffectController(options, effects);
    assertNextStepEffectExecutionComplete(effects, inspected.plan);
    for (const publish of deferred) publish();
    return deferred.length ? resolveNextStep(options) : result;
}

function parseTaskIdFromPreflightPath(preflightPath: string): string | null {
    const basename = path.basename(preflightPath).trim();
    const suffix = '-preflight.json';
    if (!basename.endsWith(suffix)) {
        return null;
    }
    return basename.slice(0, -suffix.length) || null;
}

function pickConsistentTaskId(candidates: Array<{ source: string; value: string | null }>): string {
    const normalized = candidates
        .map((candidate) => ({
            source: candidate.source,
            value: String(candidate.value || '').trim()
        }))
        .filter((candidate) => candidate.value);
    const uniqueValues = [...new Set(normalized.map((candidate) => candidate.value))];
    if (uniqueValues.length > 1) {
        throw new Error(`Conflicting task identifiers for next-step: ${normalized.map((candidate) => `${candidate.source}=${candidate.value}`).join(', ')}.`);
    }
    return uniqueValues[0] || '';
}

export function resolveNextStepFromCliOptions(options: {
    taskId?: unknown;
    repoRoot?: unknown;
    eventsRoot?: unknown;
    reviewsRoot?: unknown;
    preflightPath?: unknown;
    positionals?: unknown;
    executeEffects?: unknown;
    effectPlanSha256?: unknown;
    inspectionRetry?: unknown;
}, onCloseoutCandidate?: () => void): NextStepResult {
    const repoRoot = path.resolve(String(options.repoRoot || '.'));
    const positionals = Array.isArray(options.positionals)
        ? options.positionals.map((value) => String(value || '').trim()).filter(Boolean)
        : [];
    const preflightPathText = String(options.preflightPath || '').trim();
    let resolvedPreflightPath: string | null = null;
    if (preflightPathText) {
        const rejectedPreflightPath = normalizePath(path.resolve(repoRoot, preflightPathText));
        try {
            resolvedPreflightPath = resolvePathInsideRepo(preflightPathText, repoRoot, { allowMissing: true });
        } catch {
            throw new Error(
                `PreflightPath must resolve inside repo root without symlink or junction escape: ${rejectedPreflightPath}. ` +
                'The derived ReviewsRoot must resolve inside repo root without symlink or junction escape.'
            );
        }
    }
    const taskId = pickConsistentTaskId([
        { source: '--task-id', value: String(options.taskId || '').trim() || null },
        { source: 'positional', value: positionals[0] || null },
        { source: '--preflight-path', value: resolvedPreflightPath ? parseTaskIdFromPreflightPath(resolvedPreflightPath) : null }
    ]);
    let reviewsRoot: string | null = resolvedPreflightPath ? path.dirname(resolvedPreflightPath) : null;
    if (options.reviewsRoot) {
        const requestedReviewsRoot = String(options.reviewsRoot).trim();
        const rejectedReviewsRoot = normalizePath(path.resolve(repoRoot, requestedReviewsRoot));
        try {
            reviewsRoot = resolvePathInsideRepo(requestedReviewsRoot, repoRoot, { allowMissing: true });
        } catch {
            throw new Error(
                `ReviewsRoot must resolve inside repo root without symlink or junction escape: ${rejectedReviewsRoot}`
            );
        }
    }
    const eventsRoot = options.eventsRoot
        ? resolvePathInsideRepo(String(options.eventsRoot), repoRoot, { allowMissing: true })
        : null;
    const nextStepOptions = {
        taskId,
        repoRoot,
        eventsRoot,
        reviewsRoot,
        preflightPath: resolvedPreflightPath,
        onCloseoutCandidate,
        inspectionRetry: String(options.inspectionRetry || '').trim() || null
    };
    const executeEffects = options.executeEffects === true;
    const effectPlanSha256 = String(options.effectPlanSha256 || '').trim();
    if (executeEffects) {
        return executeNextStepEffects(nextStepOptions, effectPlanSha256);
    }
    if (effectPlanSha256) {
        throw new Error('--effect-plan-sha256 requires --execute-effects.');
    }
    return resolveNextStep(nextStepOptions);
}
