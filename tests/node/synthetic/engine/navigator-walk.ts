import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { DEFAULT_BUNDLE_NAME } from '../../../../src/core/constants';
import { PROJECT_MEMORY_REQUIRED_FILE_NAMES } from '../../../../src/core/project-memory';
import { handleSetup } from '../../../../src/cli/commands/setup';
import { handleGate } from '../../../../src/cli/commands/gate-command';
import { splitCommandLine } from '../../../../src/core/command-line';
import { withNextStepMeasurement, type NextStepMeasurement } from '../../../../src/core/next-step-measurement';
import { executeNextStepEffects, resolveNextStep } from '../../../../src/gates/next-step';
import { buildNextStepInstruction } from '../../../../src/gates/next-step/next-step-command-formatters';
import { TRUST_BOUNDARY_ANALYSIS_RULE_ID } from '../../../../src/core/trust-boundary-analysis';
import { runAgentInit } from '../../../../src/lifecycle/agent-init';
import type { StandFinding } from '../../../../scripts/node-foundation/synthetic/model';
import { runDiagnostics, type DiagnosticRecord } from '../../../../scripts/node-foundation/diagnose-next-step';
import { initializeGitRepo, runGit } from '../../cli/commands/gate-test-helpers';
import { buildCurrentReviewCycleCaseResolutions } from '../../cli/commands/gates/review-cycle/gates-review-cycle-fixtures';
import {
    buildFailedJsonReviewReport,
    buildNoFindingsJsonReviewReport
} from '../../cli/commands/gates/review-result/gates-command-review-result-fixtures';

// Drives one synthetic task through the real navigator (tests/node/synthetic/README.md): the agent only runs
// the command next-step gives it, edits files and answers what a real agent would answer.
export const WALK_TASK_ID = 'T-WALK';
const MAX_WALK_STEPS = 800;
const MAX_SAME_COMMAND = 3;
const REVIEWER_WORK_MS = 11_000;
const COMPILE_COMMAND = 'node scripts/build-check.cjs';
const FULL_SUITE_COMMAND = 'node scripts/full-suite-check.cjs';
const COMPILE_FAILURE_FLAG = '.git/walk-fail-compile';
const FULL_SUITE_FAILURE_FLAG = '.git/walk-fail-full-suite';
const REVIEW_SKILLS = ['testing-strategy', 'performance-review', 'api-contract-review', 'architecture-review', 'refactor-playbook'];

export interface WalkEdit {
    path: string;
    append: string;
}

/** What goes wrong during a walk; each one happens once. */
export type WalkDisturbance =
    | { kind: 'fail-compile' }
    | { kind: 'fail-full-suite' }
    | { kind: 'repeat-command'; gate: string }
    | { kind: 'late-edit'; gate: string; edit: WalkEdit }
    | { kind: 'broken-report'; lane: string }
    | { kind: 'fast-reviewer'; lane: string };

export interface WalkScenario {
    id: string;
    mode?: 'strict_sequential' | 'parallel_all' | 'test_after_code' | 'code_first_optional';
    requiredLanes?: string[];
    reviewOrder?: string[];
    edits: WalkEdit[];
    /** Failed attempts per lane: the first N reviews of that lane report a finding. */
    failures?: Partial<Record<string, number>>;
    failureAttempts?: Record<string, number[]>;
    customLane?: boolean;
    /** The fix written after each failed review. */
    fix?: WalkEdit[];
    disturbances?: WalkDisturbance[];
    /** Fresh reviewer launches per lane the review contract requires. */
    expectedReviews: Record<string, number>;
    /** Launch order and mode derived from the review rule table. */
    expectedModes: string[];
    /** Gates whose command this scenario makes fail on purpose. */
    expectedFailingGates?: string[];
}

export interface WalkStep {
    index: number;
    gate: string | null;
    status: string;
    command: string | null;
    navigatorMs: number;
    commandMs: number;
    exitCode: number | null;
    output: string;
    reason: string;
    taskEvents: number;
    workspaceSha256: string;
    measurement: NextStepMeasurement | null;
    diagnostic?: DiagnosticRecord;
}

export type WalkOutcome = 'done' | 'dead_end' | 'loop' | 'step_limit' | 'agent_stuck';

export interface WalkReview {
    lane: string;
    mode: string;
}

export interface WalkResult {
    scenarioId: string;
    outcome: WalkOutcome;
    detail: string;
    steps: WalkStep[];
    reviewsByLane: Record<string, number>;
    reviews: WalkReview[];
    events: Array<{ type: string; details: Record<string, unknown> }>;
}

interface WalkContext {
    repoRoot: string;
    scenario: WalkScenario;
    steps: WalkStep[];
    reviewsByLane: Record<string, number>;
    reviewerLaunchCommands: Record<string, string>;
    reviews: WalkReview[];
    disturbances: WalkDisturbance[];
    implemented: boolean;
    fixPending: boolean;
}

function writeTextFile(filePath: string, content: string): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, 'utf8');
}

function hideConsole<T>(capture: string[], action: () => Promise<T>): Promise<T> {
    const originalLog = console.log;
    const originalError = console.error;
    const originalWarn = console.warn;
    const record = (...values: unknown[]) => { capture.push(values.map(String).join(' ')); };
    console.log = record;
    console.error = record;
    console.warn = record;
    return action().finally(() => {
        console.log = originalLog;
        console.error = originalError;
        console.warn = originalWarn;
    });
}

// The reviewer timing guard needs a real work window; the stand moves the clock instead of sleeping.
let clockOffsetMs = 0;
const RealDate = Date;
class ShiftedDate extends RealDate {
    constructor(...values: unknown[]) {
        if (values.length === 0) super(RealDate.now() + clockOffsetMs);
        else super(...values as [number]);
    }
    static override now(): number {
        return RealDate.now() + clockOffsetMs;
    }
}

function withShiftedClock<T>(action: () => Promise<T>): Promise<T> {
    globalThis.Date = ShiftedDate as DateConstructor;
    return action().finally(() => {
        globalThis.Date = RealDate;
        clockOffsetMs = 0;
    });
}

// The flag lives in .git, so failing a command changes nothing the task diff can see.
function failingOnceScript(flag: string, label: string): string {
    return [
        'const fs = require("node:fs");',
        'if (fs.existsSync("' + flag + '")) {',
        '    fs.rmSync("' + flag + '");',
        '    console.error("' + label + ' failed");',
        '    process.exit(1);',
        '}',
        'console.log("' + label + ' ok");',
        ''
    ].join('\n');
}

// Security changes must name a test of a trust boundary; the quality checklist and the reviewers bind to it.
const TRUST_BOUNDARY_SCENARIO = 'rejects replaced session evidence';
const TRUST_BOUNDARY_TEST_FILE = 'tests/auth.test.cjs';
const TRUST_BOUNDARY_MATRIX = [{
    boundary_id: 'TB-WALK-001',
    boundary: 'Synthetic session token to the status renderer',
    authority_source: 'The session file in the task diff',
    mutable_inputs: ['session token'],
    integrity_evidence: ['session sha256'],
    canonical_reconstruction: 'Rebuild the session from the current source file.',
    toctou_replay: 'Reject a stale or replaced session.',
    negative_paths: [{
        kind: 'replaced',
        scenario: TRUST_BOUNDARY_SCENARIO,
        expected_behavior: 'Reject the replaced session.',
        evidence_files: [TRUST_BOUNDARY_TEST_FILE + '#' + TRUST_BOUNDARY_SCENARIO]
    }]
}];

function seedProject(workspaceRoot: string): void {
    writeTextFile(path.join(workspaceRoot, TRUST_BOUNDARY_TEST_FILE), [
        'const assert = require("node:assert/strict");',
        'const test = require("node:test");',
        '',
        'test("' + TRUST_BOUNDARY_SCENARIO + '", () => {',
        '    assert.equal(true, true);',
        '});',
        ''
    ].join('\n'));
    writeTextFile(path.join(workspaceRoot, 'package.json'), `${JSON.stringify({ name: 'walk-fixture', private: true }, null, 2)}\n`);
    writeTextFile(path.join(workspaceRoot, 'docs', 'guide.md'), '# Guide\n');
    writeTextFile(path.join(workspaceRoot, 'src', 'app.ts'), 'export function renderStatus() {\n    return "ready";\n}\n');
    writeTextFile(path.join(workspaceRoot, 'tests', 'app.test.ts'), 'import test from "node:test";\n\ntest("status", () => undefined);\n');
    writeTextFile(path.join(workspaceRoot, 'scripts', 'build-check.cjs'), failingOnceScript(COMPILE_FAILURE_FLAG, 'build'));
    writeTextFile(path.join(workspaceRoot, 'scripts', 'full-suite-check.cjs'), failingOnceScript(FULL_SUITE_FAILURE_FLAG, 'full suite'));
}

function configureBundle(bundleRoot: string, sourceRoot: string): void {
    const configPath = path.join(bundleRoot, 'live', 'config', 'workflow-config.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, Record<string, unknown>>;
    Object.assign(config.full_suite_validation, { enabled: true, command: FULL_SUITE_COMMAND, timeout_ms: 120_000 });
    config.compile_gate.command = COMPILE_COMMAND;
    fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    writeTextFile(path.join(bundleRoot, 'live', 'config', 'review-capabilities.json'), `${JSON.stringify({
        code: true, db: true, security: true, refactor: true, api: true, test: true, performance: true, infra: true, dependency: true
    }, null, 2)}\n`);
    for (const skill of REVIEW_SKILLS) {
        writeTextFile(path.join(bundleRoot, 'live', 'skills', skill, 'SKILL.md'), fs.readFileSync(
            path.join(sourceRoot, 'template', 'skill-packs', 'quality-architecture', 'skills', skill, 'SKILL.md'), 'utf8'));
    }
    writeTextFile(path.join(bundleRoot, 'live/skills/devops-k8s/SKILL.md'), fs.readFileSync(
        path.join(sourceRoot, 'template/skill-packs/devops-k8s/skills/devops-k8s/SKILL.md'), 'utf8'));
    const profilesPath = path.join(bundleRoot, 'live', 'config', 'profiles.json');
    const profiles = JSON.parse(fs.readFileSync(profilesPath, 'utf8')) as {
        built_in_profiles: Record<string, { task_decomposition?: { enabled?: boolean } }>;
    };
    profiles.built_in_profiles.balanced.task_decomposition = { enabled: false };
    fs.writeFileSync(profilesPath, `${JSON.stringify(profiles, null, 2)}\n`, 'utf8');
    const commandsPath = path.join(bundleRoot, 'live', 'docs', 'agent-rules', '40-commands.md');
    fs.writeFileSync(commandsPath, fs.readFileSync(commandsPath, 'utf8').replace(/<[a-z][a-z -]* command>/gu, COMPILE_COMMAND), 'utf8');
    for (const fileName of PROJECT_MEMORY_REQUIRED_FILE_NAMES) {
        writeTextFile(path.join(bundleRoot, 'live', 'docs', 'project-memory', fileName),
            `# ${fileName}\n\nSynthetic walk fixture memory for ${fileName}.\n`);
    }
}

export async function createWalkTemplate(sourceRoot: string): Promise<string> {
    const packageJson = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'package.json'), 'utf8')) as { name: string; version: string };
    const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-walk-template-'));
    const bundleRoot = path.join(workspaceRoot, DEFAULT_BUNDLE_NAME);
    runGit(workspaceRoot, ['init']);
    writeTextFile(path.join(bundleRoot, 'runtime', 'init-answers.json'), `${JSON.stringify({
        AssistantLanguage: 'English', AssistantBrevity: 'concise', SourceOfTruth: 'Codex', EnforceNoAutoCommit: 'false',
        ClaudeOrchestratorFullAccess: 'false', TokenEconomyEnabled: 'true', ProviderMinimalism: 'false',
        CollectedVia: 'CLI_NONINTERACTIVE', ActiveAgentFiles: 'AGENTS.md'
    }, null, 2)}\n`);
    await hideConsole([], () => handleSetup(
        ['--target-root', workspaceRoot, '--no-prompt', '--skip-verify', '--skip-manifest-validation', '--source-of-truth', 'Codex'],
        packageJson, sourceRoot));
    seedProject(workspaceRoot);
    configureBundle(bundleRoot, sourceRoot);
    runAgentInit({
        targetRoot: workspaceRoot, activeAgentFiles: 'AGENTS.md', projectRulesUpdated: 'yes', skillsPrompted: 'yes',
        ordinaryDocPaths: 'CHANGELOG.md', verifyRunner: () => ({ passed: true }), manifestRunner: () => ({ passed: true })
    });
    fs.writeFileSync(path.join(workspaceRoot, 'TASK.md'), [
        '| ID | Status | Priority | Area | Title | Owner | Updated | Profile | Notes |',
        '|---|---|---|---|---|---|---|---|---|',
        `| ${WALK_TASK_ID} | 🟦 TODO | P1 | testing/synthetic-walk | Change the status renderer | fixture | 2026-10-30 | balanced | Synthetic navigator walk. |`,
        ''
    ].join('\n'), 'utf8');
    initializeGitRepo(workspaceRoot);
    return workspaceRoot;
}

function hashWorkspace(repoRoot: string): string {
    const state = [runGit(repoRoot, ['status', '--porcelain=v1']), runGit(repoRoot, ['diff'])] as unknown;
    return createHash('sha256').update(JSON.stringify(state)).digest('hex');
}

function applyEdits(repoRoot: string, edits: readonly WalkEdit[]): void {
    for (const edit of edits) {
        const filePath = path.join(repoRoot, edit.path);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.appendFileSync(filePath, edit.append, 'utf8');
    }
}

async function runCommand(command: string): Promise<{ exitCode: number; output: string }> {
    const argv = splitCommandLine(command);
    return runGate(argv.slice(argv.indexOf('gate') + 1));
}

async function runGate(gateArgv: string[]): Promise<{ exitCode: number; output: string }> {
    const output: string[] = [];
    const previousExitCode = process.exitCode;
    try {
        process.exitCode = 0;
        await hideConsole(output, () => handleGate(gateArgv));
        return { exitCode: Number(process.exitCode ?? 0), output: output.join('\n') };
    } catch (error: unknown) {
        return { exitCode: 1, output: [...output, error instanceof Error ? error.message : String(error)].join('\n') };
    } finally {
        process.exitCode = previousExitCode;
    }
}

function navigate(repoRoot: string, scenarioId: string): { result: ReturnType<typeof resolveNextStep>; ms: number; measurement: NextStepMeasurement | null; diagnostic?: DiagnosticRecord } {
    const outputDir = process.env.GARDA_SYNTHETIC_WALK_DIAGNOSTICS;
    if (outputDir) {
        const run = runDiagnostics({ repoRoot, taskId: WALK_TASK_ID, outputDir, label: scenarioId,
            cpuProfile: process.env.GARDA_SYNTHETIC_WALK_DIAGNOSTICS_CPU === '1' });
        const diagnostic = run.records[0];
        if (run.exitCode || diagnostic.issues.length) throw new Error('Navigator diagnostics failed: ' + JSON.stringify(diagnostic.issues));
        return {
            result: JSON.parse(fs.readFileSync(diagnostic.stdout_file, 'utf8')) as ReturnType<typeof resolveNextStep>,
            ms: diagnostic.wall_ms, measurement: null, diagnostic
        };
    }
    let measurement: NextStepMeasurement | null = null;
    const started = performance.now();
    const result = withNextStepMeasurement(() => resolveNextStep({ taskId: WALK_TASK_ID, repoRoot }), (value) => { measurement = value; });
    return { result, ms: performance.now() - started, measurement };
}

function fillQualityAnswers(answersPath: string, changedFiles: readonly string[]): void {
    const template = JSON.parse(fs.readFileSync(answersPath, 'utf8')) as { answers: Array<Record<string, unknown>> };
    template.answers = template.answers.map((answer) => ({
        ...answer,
        status: 'PASS',
        answer: `The synthetic change stays small, so ${String(answer.rule_id)} adds no risk beyond the focused edit.`,
        evidence_files: [...changedFiles],
        actions_taken: [],
        actions_required: [],
        ...(answer.rule_id === TRUST_BOUNDARY_ANALYSIS_RULE_ID ? { trust_boundary_matrix: TRUST_BOUNDARY_MATRIX } : {})
    }));
    fs.writeFileSync(answersPath, `${JSON.stringify(template, null, 2)}\n`, 'utf8');
}

function argumentValue(command: string, name: string): string {
    const argv = splitCommandLine(command);
    const index = argv.indexOf(name);
    return index >= 0 ? String(argv[index + 1] || '') : '';
}

function fillProviderValues(command: string, reviewer: string, fixedFiles: readonly string[]): string {
    return command
        .replace(/<agent:resolved-provider-reviewer-id-from-delegated-agent>/gu, 'agent:' + reviewer)
        .replace(/<provider-owned invocation id from delegated reviewer launch result>/gu, 'provider-' + reviewer)
        .replace(/<provider-owned attestation source from delegated reviewer launch result>/gu, 'test_provider_invocation')
        .replace(/<analysis>/gu, 'the synthetic fix stays inside ' + fixedFiles.join(', ') + ' and needs the reviewed lanes only');
}

/** A reviewer confirms the focused test run itself: the ledger entry cites the test and quotes its output. */
function resolveValidationCases(repoRoot: string, report: Record<string, unknown>): void {
    if (!readTaskEvents(repoRoot).some((event) => event.type === 'INTERMEDIATE_COMMAND_RUN')) return;
    const resolutions = buildCurrentReviewCycleCaseResolutions(repoRoot, WALK_TASK_ID);
    const ledger = report.coverage_ledger as { entries: Array<{ obligation_id: string; evidence: Array<{ location: string }>; case_resolution?: unknown }> };
    for (const entry of ledger.entries) {
        if (!(entry.obligation_id in resolutions)) continue;
        entry.case_resolution = resolutions[entry.obligation_id];
        entry.evidence[0].location = TRUST_BOUNDARY_TEST_FILE + ':1';
    }
}

function writeReviewerReport(repoRoot: string, command: string, lane: string, content: 'failed' | 'clean' | 'broken'): void {
    const launchPath = path.resolve(repoRoot, argumentValue(command, '--reviewer-launch-artifact-path'));
    const launch = JSON.parse(fs.readFileSync(launchPath, 'utf8')) as { review_output_path?: string };
    const contextPath = reviewContextPath(repoRoot, lane);
    const build = content === 'failed' ? buildFailedJsonReviewReport : buildNoFindingsJsonReviewReport;
    const report = build(contextPath, WALK_TASK_ID, lane);
    resolveValidationCases(repoRoot, report);
    const outputPath = path.resolve(repoRoot, String(launch.review_output_path || ''));
    // Documents are no review evidence, so the reviewer cites the code even when a document changed first.
    writeTextFile(outputPath, content === 'broken' ? 'not a review report\n'
        : (JSON.stringify(report, null, 2) + '\n').replaceAll('"docs/guide.md:1"', '"src/app.ts:1"'));
    // The file is written on the stand's clock, not on the machine's.
    const now = new Date();
    fs.utimesSync(outputPath, now, now);
}

function reviewContextPath(repoRoot: string, lane: string): string {
    return path.join(repoRoot, DEFAULT_BUNDLE_NAME, 'runtime', 'reviews', WALK_TASK_ID + '-' + lane + '-review-context.json');
}

function readTaskEvents(repoRoot: string): WalkResult['events'] {
    const eventsPath = path.join(repoRoot, DEFAULT_BUNDLE_NAME, 'runtime', 'task-events', WALK_TASK_ID + '.jsonl');
    if (!fs.existsSync(eventsPath)) return [];
    return fs.readFileSync(eventsPath, 'utf8').split('\n').filter(Boolean).map((line) => {
        const event = JSON.parse(line) as { event_type: string; details?: Record<string, unknown> };
        return { type: event.event_type, details: event.details ?? {} };
    });
}

function takeDisturbance<K extends WalkDisturbance['kind']>(
    context: WalkContext, kind: K, key: string
): Extract<WalkDisturbance, { kind: K }> | null {
    const index = context.disturbances.findIndex((entry) => entry.kind === kind
        && (('gate' in entry && entry.gate === key) || ('lane' in entry && entry.lane === key) || (!('gate' in entry) && !('lane' in entry))));
    return index < 0 ? null : context.disturbances.splice(index, 1)[0] as Extract<WalkDisturbance, { kind: K }>;
}

function completeReviewer(context: WalkContext, command: string, lane: string): void {
    context.reviewerLaunchCommands[lane] = command;
    const attempt = context.reviewsByLane[lane] = (context.reviewsByLane[lane] ?? 0) + 1;
    const failed = context.scenario.failureAttempts?.[lane]?.includes(attempt)
        ?? attempt <= (context.scenario.failures?.[lane] ?? 0);
    if (!takeDisturbance(context, 'fast-reviewer', lane)) clockOffsetMs += REVIEWER_WORK_MS;
    writeReviewerReport(context.repoRoot, command, lane,
        takeDisturbance(context, 'broken-report', lane) ? 'broken' : failed ? 'failed' : 'clean');
    const reviewContext = JSON.parse(fs.readFileSync(reviewContextPath(context.repoRoot, lane), 'utf8')) as {
        review_execution?: { mode?: string };
    };
    context.reviews.push({ lane, mode: reviewContext.review_execution?.mode ?? 'unknown' });
    context.fixPending = failed;
}

async function continueReviewer(context: WalkContext, command: string, lane: string): Promise<string | null> {
    const artifactPath = path.join(context.repoRoot, DEFAULT_BUNDLE_NAME, 'runtime/reviews', WALK_TASK_ID + '-' + lane + '-output-correction.json');
    if (!fs.existsSync(artifactPath)) return null;
    const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8')) as {
        binding: { reviewer_identity: string; reviewer_invocation_event_sha256: string };
        recovery: { selected_transport: string };
        transport_binding: { provider_invocation_id: string };
    };
    if (!['live_reviewer_continuation', 'api_conversation_continuation'].includes(artifact.recovery.selected_transport)) return null;
    const launchCommand = context.reviewerLaunchCommands[lane];
    if (!launchCommand) throw new Error('Correction lost the original open reviewer.');
    writeReviewerReport(context.repoRoot, launchCommand, lane, 'clean');
    const launchPath = path.resolve(context.repoRoot, argumentValue(launchCommand, '--reviewer-launch-artifact-path'));
    const launch = JSON.parse(fs.readFileSync(launchPath, 'utf8')) as { review_output_path: string };
    const response = await runGate(['record-review-output-correction-response', '--task-id', WALK_TASK_ID,
        '--review-type', lane, '--correction-artifact-path', artifactPath, '--review-output-path', launch.review_output_path,
        '--reviewer-identity', artifact.binding.reviewer_identity, '--provider-invocation-id', artifact.transport_binding.provider_invocation_id,
        '--attestation-source', argumentValue(launchCommand, '--attestation-source'), '--repo-root', '.']);
    if (response.exitCode) throw new Error(response.output);
    return command.replace(/^.*?\|\s*(?=node\s)/u, '')
        .replace('--review-output-stdin', '--review-output-path ' + JSON.stringify(launch.review_output_path));
}

/** Does what a real agent does for a step without a gate command; false when it has nothing left to do. */
async function actWithoutGate(context: WalkContext, result: ReturnType<typeof resolveNextStep>): Promise<boolean> {
    if (!context.implemented && ['implementation', 'materialize-planned-scope'].includes(String(result.next_gate))) {
        applyEdits(context.repoRoot, context.scenario.edits);
        context.implemented = true;
        return true;
    }
    if (context.fixPending && context.scenario.fix) {
        applyEdits(context.repoRoot, context.scenario.fix);
        context.fixPending = false;
        return true;
    }
    if (result.next_gate === 'run-intermediate-command' || result.next_gate === 'project-validation-evidence') {
        return (await runGate(['run-intermediate-command', '--task-id', WALK_TASK_ID, '--command-source', 'targeted-test',
            '--command', 'node --test --test-name-pattern="' + TRUST_BOUNDARY_SCENARIO + '" ' + TRUST_BOUNDARY_TEST_FILE,
            '--selected-case', JSON.stringify({ source: TRUST_BOUNDARY_TEST_FILE, case_id: TRUST_BOUNDARY_SCENARIO, selector: TRUST_BOUNDARY_SCENARIO }),
            '--preflight-path', DEFAULT_BUNDLE_NAME + '/runtime/reviews/' + WALK_TASK_ID + '-preflight.json', '--repo-root', '.'])).exitCode === 0;
    }
    const answersPath = result.quality_checklist?.answers_template_path;
    if (result.next_gate === 'quality-checklist' && answersPath) {
        fillQualityAnswers(path.resolve(context.repoRoot, answersPath), context.scenario.edits.map((edit) => edit.path));
        return true;
    }
    return false;
}

async function runStep(context: WalkContext, step: WalkStep, command: string): Promise<void> {
    const started = performance.now();
    const run = await runCommand(command);
    step.commandMs = performance.now() - started;
    step.exitCode = run.exitCode;
    step.output = run.output.slice(-2000);
    clockOffsetMs += 1;
    if (run.exitCode === 0 && takeDisturbance(context, 'repeat-command', String(step.gate))) {
        await runCommand(command);
        clockOffsetMs += 1;
    }
}

async function walkSteps(context: WalkContext): Promise<{ outcome: WalkOutcome; detail: string }> {
    const { repoRoot, steps } = context;
    const seen = new Set<string>();
    let repeats = 0;
    for (let index = 0; index < MAX_WALK_STEPS; index += 1) {
        const { result, ms, measurement, diagnostic } = navigate(repoRoot, context.scenario.id);
        const launchCommand = result.commands.find((entry) => entry.command.includes('launch_artifact_path'))?.command;
        let command = launchCommand ?? result.commands[0]?.command ?? null;
        const lane = command ? argumentValue(command, '--review-type') : '';
        if (command) {
            command = fillProviderValues(command, 'walk-' + (lane || 'task') + '-' + String(context.reviewsByLane[lane] ?? 0),
                (context.scenario.fix ?? context.scenario.edits).map((edit) => edit.path));
        }
        const workspaceSha256 = hashWorkspace(repoRoot);
        const taskEvents = readTaskEvents(repoRoot).length;
        const step: WalkStep = {
            index, gate: result.next_gate, status: result.status, command, navigatorMs: ms, commandMs: 0,
            exitCode: null, output: '', reason: result.reason || '', taskEvents, workspaceSha256, measurement,
            ...(diagnostic ? { diagnostic } : {})
        };
        steps.push(step);
        if (result.status === 'DONE') return { outcome: 'done', detail: '' };
        const previous = steps[steps.length - 2];
        repeats = previous && previous.gate === step.gate && previous.command === step.command ? repeats + 1 : 0;
        const stateKey = [result.status, result.next_gate, command, workspaceSha256, taskEvents].join('|');
        if (seen.has(stateKey) || repeats >= MAX_SAME_COMMAND) {
            return { outcome: 'loop', detail: result.next_gate + ': ' + (previous?.output || result.reason || '') };
        }
        seen.add(stateKey);
        const lateEdit = takeDisturbance(context, 'late-edit', String(result.next_gate));
        if (lateEdit) {
            applyEdits(repoRoot, [lateEdit.edit]);
            continue;
        }
        if (!command || !splitCommandLine(command).includes('gate')) {
            if (isDeadEnd(result)) return { outcome: 'dead_end', detail: result.next_gate + ': ' + result.reason };
            if (await actWithoutGate(context, result)) continue;
            return { outcome: 'agent_stuck', detail: result.next_gate + ': ' + result.reason };
        }
        if (result.next_gate === 'next-step-effect') {
            const planSha256 = /--effect-plan-sha256\s+["']?([a-f0-9]{64})/u.exec(command)?.[1] || '';
            executeNextStepEffects({ taskId: WALK_TASK_ID, repoRoot }, planSha256);
            continue;
        }
        // Stdin stays closed in-process: a real agent pipes the output, the stand reports the step instead of hanging.
        if (command.includes('--review-output-stdin')) {
            const corrected = await continueReviewer(context, command, lane);
            if (!corrected) return { outcome: 'agent_stuck', detail: result.next_gate + ': ' + result.reason + ' ' + (previous?.output ?? '') };
            command = corrected;
            step.command = command;
        }
        if (context.fixPending && result.next_gate === 'restart-review-cycle') await actWithoutGate(context, result);
        if (result.next_gate === 'complete-reviewer-launch') completeReviewer(context, command, lane);
        await runStep(context, step, command);
    }
    return { outcome: 'step_limit', detail: '' };
}

/** The T-403 dead end: blocked with neither a command nor an instruction. */
export function isDeadEnd(result: Pick<ReturnType<typeof resolveNextStep>,
    'status' | 'next_gate' | 'task_id' | 'navigator_command' | 'commands' | 'reason'>): boolean {
    const instruction = buildNextStepInstruction(result);
    return result.status === 'BLOCKED' && result.commands.length === 0
        && (!instruction || (!result.reason.trim() && instruction.startsWith('do what Reason says')));
}

export async function walkTask(templateRoot: string, scenario: WalkScenario): Promise<WalkResult> {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-walk-'));
    fs.cpSync(templateRoot, repoRoot, { recursive: true });
    if (scenario.customLane) {
        writeTextFile(path.join(repoRoot, DEFAULT_BUNDLE_NAME, 'live/config/review-catalog.json'), JSON.stringify({
            version: 1, custom_review_types: [{ id: 'custom-quality', display_label: 'Custom quality', enabled_by_default: false,
                skill_id: 'code-review', trigger: { mode: 'signals', signal_ids: ['path:app'] },
                coverage_category_ids: ['maintainability'], reviewer_role: { role_id: 'quality-reviewer', focus_tags: ['maintainability'] } }]
        }) + '\n');
        const pathsConfigPath = path.join(repoRoot, DEFAULT_BUNDLE_NAME, 'live/config/paths.json');
        const pathsConfig = JSON.parse(fs.readFileSync(pathsConfigPath, 'utf8')) as { triggers: Record<string, string[]> };
        pathsConfig.triggers['custom-quality'] = ['^src/app[.]ts$'];
        writeTextFile(pathsConfigPath, JSON.stringify(pathsConfig) + '\n');
        const capabilitiesPath = path.join(repoRoot, DEFAULT_BUNDLE_NAME, 'live/config/review-capabilities.json');
        const capabilities = JSON.parse(fs.readFileSync(capabilitiesPath, 'utf8'));
        capabilities['custom-quality'] = true;
        writeTextFile(capabilitiesPath, JSON.stringify(capabilities) + '\n');
    }
    if (scenario.mode) {
        const configPath = path.join(repoRoot, DEFAULT_BUNDLE_NAME, 'live/config/workflow-config.json');
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { review_execution_policy: { mode: string } };
        config.review_execution_policy.mode = scenario.mode;
        writeTextFile(configPath, JSON.stringify(config, null, 2) + '\n');
    }
    if (scenario.requiredLanes || scenario.reviewOrder) {
        const profilesPath = path.join(repoRoot, DEFAULT_BUNDLE_NAME, 'live/config/profiles.json');
        const profiles = JSON.parse(fs.readFileSync(profilesPath, 'utf8')) as { built_in_profiles: { balanced: {
            review_policy: Record<string, unknown>;
            review_remediation_mode_policy: { delta_eligible_review_types: string[] };
            review_dependency_graph?: { preparation_order: string[]; dependencies: Record<string, string[]> };
        } } };
        for (const lane of scenario.requiredLanes ?? []) profiles.built_in_profiles.balanced.review_policy[lane] = true;
        if (scenario.customLane) {
            profiles.built_in_profiles.balanced.review_remediation_mode_policy.delta_eligible_review_types.push('custom-quality');
            profiles.built_in_profiles.balanced.review_remediation_mode_policy.delta_eligible_review_types.sort();
        }
        if (scenario.reviewOrder) profiles.built_in_profiles.balanced.review_dependency_graph = {
            preparation_order: scenario.reviewOrder,
            dependencies: Object.fromEntries(scenario.reviewOrder.map((lane) => [lane, []]))
        };
        writeTextFile(profilesPath, JSON.stringify(profiles, null, 2) + '\n');
    }
    if (scenario.mode || scenario.requiredLanes || scenario.reviewOrder) {
        const taskQueue = fs.readFileSync(path.join(repoRoot, 'TASK.md'), 'utf8');
        runAgentInit({
            targetRoot: repoRoot, activeAgentFiles: 'AGENTS.md', projectRulesUpdated: 'yes', skillsPrompted: 'yes',
            ordinaryDocPaths: 'CHANGELOG.md', verifyRunner: () => ({ passed: true }), manifestRunner: () => ({ passed: true })
        });
        writeTextFile(path.join(repoRoot, 'TASK.md'), taskQueue);
    }
    const originalCwd = process.cwd();
    const context: WalkContext = {
        repoRoot, scenario, steps: [], reviewsByLane: {}, reviewerLaunchCommands: {}, reviews: [],
        disturbances: [...scenario.disturbances ?? []], implemented: false, fixPending: false
    };
    if (context.disturbances.some((entry) => entry.kind === 'fail-compile')) writeTextFile(path.join(repoRoot, COMPILE_FAILURE_FLAG), '');
    if (context.disturbances.some((entry) => entry.kind === 'fail-full-suite')) writeTextFile(path.join(repoRoot, FULL_SUITE_FAILURE_FLAG), '');
    // The project's own tests run as plain child processes, not as children of this test.
    const testContext = process.env.NODE_TEST_CONTEXT;
    delete process.env.NODE_TEST_CONTEXT;
    process.chdir(repoRoot);
    try {
        return await withShiftedClock(async () => {
            const { outcome, detail } = await walkSteps(context);
            const events = readTaskEvents(repoRoot);
            return { scenarioId: scenario.id, outcome, detail, steps: context.steps, reviewsByLane: context.reviewsByLane, reviews: context.reviews, events };
        });
    } finally {
        if (testContext !== undefined) process.env.NODE_TEST_CONTEXT = testContext;
        process.chdir(originalCwd);
        fs.rmSync(repoRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
}

/** What the walk did against what the scenario expects; every finding is a stable id. */
export function compareWalk(scenario: WalkScenario, result: WalkResult): StandFinding[] {
    const findings: StandFinding[] = [];
    const add = (kind: StandFinding['kind'], id: string, summary: string) => findings.push({ layer: 'walk', kind, id, summary, detail: {} });
    if (result.outcome !== 'done') add('safety', 'walk:outcome:' + result.outcome + ':' + scenario.id, result.detail.slice(0, 400));
    for (const lane of new Set([...Object.keys(scenario.expectedReviews), ...Object.keys(result.reviewsByLane)])) {
        const expected = scenario.expectedReviews[lane] ?? 0;
        const observed = result.reviewsByLane[lane] ?? 0;
        if (expected !== observed) {
            add(observed < expected ? 'safety' : 'economy', 'walk:reviews:' + expected + '->' + observed + ':' + lane + ':' + scenario.id,
                'Lane ' + lane + ' launched ' + observed + ' fresh reviewers, the contract expects ' + expected + '.');
        }
    }
    const modes = result.reviews.map((review) => review.lane + ':' + review.mode).join(' ');
    if (scenario.expectedModes.join(' ') !== modes) {
        add('contract', 'walk:modes:' + scenario.id, 'Expected ' + scenario.expectedModes.join(' ') + ', observed ' + modes + '.');
    }
    for (const step of result.steps) {
        if (step.exitCode && !(scenario.expectedFailingGates ?? []).includes(String(step.gate))) {
            add('safety', 'walk:gate-failed:' + step.gate + ':' + scenario.id, step.output.slice(-400));
        }
    }
    return findings;
}
