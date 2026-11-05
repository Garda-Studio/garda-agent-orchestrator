import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { StandFinding } from '../../../scripts/node-foundation/synthetic/model';
import { compareWalk, createWalkTemplate, walkTask, walkTaskFamily, WALK_PROVIDER, type WalkResult, type WalkScenario } from './engine/navigator-walk';
import { buildWalkReport, renderWalkReport } from './engine/walk-report';
import { anomalyFindings } from './engine/walk-metrics';
import { buildSweepScenarios, replaySweepScenarios, sweepApplicability, type SweepInjection } from './engine/walk-sweep';
import { WALK_SCENARIOS } from './engine/walk-scenarios';
import { matchesDisturbanceSelection, walkRunPlan } from './engine/walk-plan';
import { EXTERNAL_NAVIGATION_SOURCES } from './engine/walk-routes';
import { getProviderEntryById, getProviderEnvironmentDetectionMarkers, normalizeProviderId } from '../../../src/core/provider/provider-registry';

// Walks name their provider explicitly. The operator's own agent shell (for example CLAUDECODE inside Claude Code)
// must not change runtime identity resolution, or the verdict would depend on where the stand was started.
for (const marker of getProviderEnvironmentDetectionMarkers()) delete process.env[marker];
delete process.env.GARDA_EXECUTION_PROVIDER;
const provider = getProviderEntryById(normalizeProviderId(WALK_PROVIDER) || WALK_PROVIDER);
const marker = provider?.environmentDetection?.markers[0];
assert.ok(marker, `Synthetic walk provider '${WALK_PROVIDER}' needs a registered detection marker`);
process.env[marker] = '1';

const REPORT_ROOT = path.resolve(process.env.GARDA_SYNTHETIC_WALK_REPORT || fs.mkdtempSync(path.join(os.tmpdir(), 'garda-walk-report-')));
// A discovery run sets none of the walk variables and therefore walks the sample only.
const PLAN = walkRunPlan(process.env, WALK_SCENARIOS.map(entry => entry.id));
const LEVEL = PLAN.level;
interface WorkItem { baseline: string; variants?: Array<{ id: string; injection: SweepInjection }> }

function retainRunInputs(): void {
    const files = ['tests/node/synthetic/README.md', 'tests/node/synthetic/synthetic-navigator-walk.test.ts',
        'tests/node/synthetic/walk-counter-baseline.json', 'tests/node/synthetic/walk-counter-calibration-evidence.json',
        'tests/node/synthetic/known-walk-findings.json',
        'tests/node/synthetic/known-uncovered-routes.json',
        ...EXTERNAL_NAVIGATION_SOURCES,
        ...fs.readdirSync('tests/node/synthetic/engine').filter(file => file.endsWith('.ts')).map(file => 'tests/node/synthetic/engine/' + file),
        ...execFileSync('git', ['diff', '--name-only', '--', 'src'], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/u).filter(Boolean),
        ...execFileSync('git', ['ls-files', '--others', '--exclude-standard', '-z', '--', 'src'],
            { encoding: 'utf8', windowsHide: true }).split('\0').filter(Boolean)];
    const digests: Record<string, string> = {};
    for (const file of files) {
        const bytes = fs.readFileSync(file), output = path.join(REPORT_ROOT, 'run-inputs', file);
        fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, bytes);
        digests[file] = createHash('sha256').update(bytes).digest('hex');
    }
    fs.writeFileSync(path.join(REPORT_ROOT, 'run-inputs.json'), JSON.stringify({
        sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim(),
        node: process.version, platform: process.platform, files: digests
    }, null, 2));
}

function writeReport(results: readonly WalkResult[], findings: StandFinding[]): ReturnType<typeof buildWalkReport> {
    const report = buildWalkReport(results, findings);
    fs.mkdirSync(REPORT_ROOT, { recursive: true });
    fs.writeFileSync(path.join(REPORT_ROOT, 'navigator-walk.json'), JSON.stringify(report, null, 2) + '\n');
    fs.writeFileSync(path.join(REPORT_ROOT, 'navigator-walk.md'), renderWalkReport(report));
    return report;
}

function scenarioFor(item: WorkItem): WalkScenario {
    const scenario = WALK_SCENARIOS.find(entry => entry.id === item.baseline);
    if (!scenario) throw new Error('Unknown scenario: ' + item.baseline);
    return scenario;
}

// All parallelism is between processes; clock, cwd and instrumentation are process scoped.
async function execute(items: WorkItem[], jobs: number, stage: string): Promise<{ results: WalkResult[]; findings: StandFinding[] }> {
    if (!items.length) return { results: [], findings: [] };
    fs.mkdirSync(REPORT_ROOT, { recursive: true });
    if (jobs > 1) {
        const partitions = Array.from({ length: Math.min(jobs, items.length) }, (_unused, index) => ({
            directory: path.join(REPORT_ROOT, stage + '-job-' + index), items: items.filter((_item, offset) => offset % Math.min(jobs, items.length) === index)
        }));
        const codes = await Promise.all(partitions.map(async partition => {
            fs.mkdirSync(partition.directory, { recursive: true });
            const manifest = path.join(partition.directory, 'work.json');
            fs.writeFileSync(manifest, JSON.stringify(partition.items));
            const log = fs.openSync(path.join(partition.directory, 'worker.log'), 'w');
            const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
            return await new Promise<number | null>((resolve, reject) => {
                const child = spawn(process.execPath, ['--test', __filename], { stdio: ['ignore', log, log], windowsHide: true,
                    env: { ...env, GARDA_SYNTHETIC_WALK_JOBS: '1', GARDA_SYNTHETIC_WALK_WORK: manifest, GARDA_SYNTHETIC_WALK_REPORT: partition.directory } });
                child.once('error', error => { fs.closeSync(log); reject(error); });
                child.once('close', code => { fs.closeSync(log); resolve(code); });
            });
        }));
        const results: WalkResult[] = [], findings: StandFinding[] = [];
        partitions.forEach((partition, index) => {
            const file = path.join(partition.directory, 'results.json');
            if (fs.existsSync(file)) {
                const value = JSON.parse(fs.readFileSync(file, 'utf8')) as { results: WalkResult[]; findings: StandFinding[] };
                results.push(...value.results); findings.push(...value.findings);
            }
            if (codes[index] !== 0) findings.push({ layer: 'walk', kind: 'contract', id: 'walk:worker:' + stage + ':' + index,
                summary: 'Worker exit ' + codes[index] + '; inspect ' + path.join(partition.directory, 'worker.log'),
                detail: { route: '(worker)', step: -1, replay: 'GARDA_SYNTHETIC_WALK_WORK=' + path.join(partition.directory, 'work.json') } });
        });
        return { results, findings };
    }
    const results: WalkResult[] = [], findings: StandFinding[] = [];
    const template = await createWalkTemplate(path.resolve('.'));
    try {
        for (const item of items) {
            const scenario = scenarioFor(item);
            const variants = item.variants?.map(value => ({ ...scenario, id: value.id, injection: value.injection, expectedReviews: {}, expectedModes: [] }));
            let completed: WalkResult[];
            try { completed = variants ? await walkTaskFamily(template, scenario, variants) : [await walkTask(template, scenario)]; }
            catch (error) {
                completed = (variants ?? [scenario]).map(entry => ({ scenarioId: entry.id, outcome: 'exception', detail: String(error),
                    steps: [], reviewsByLane: {}, reviews: [], events: [] }));
            }
            for (const result of completed) {
                results.push(result);
                findings.push(...compareWalk(variants?.find(entry => entry.id === result.scenarioId) ?? scenario, result));
                fs.writeFileSync(path.join(REPORT_ROOT, 'trace-' + result.scenarioId + '.json'), JSON.stringify(result));
            }
            fs.writeFileSync(path.join(REPORT_ROOT, 'results.json'), JSON.stringify({ results, findings }));
            console.log('Walk completed ' + scenario.id + (variants ? ' at step ' + variants[0].injection!.step + ' (' + variants.length + ' variants)' : ''));
        }
    } finally { fs.rmSync(template, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
    return { results, findings };
}

test('synthetic navigator coverage, disturbance and measurement stand', { timeout: PLAN.timeoutMs, concurrency: false }, async () => {
    const jobs = PLAN.jobs;
    fs.mkdirSync(REPORT_ROOT, { recursive: true });
    if (process.env.GARDA_SYNTHETIC_WALK_WORK) {
        const work = JSON.parse(fs.readFileSync(process.env.GARDA_SYNTHETIC_WALK_WORK, 'utf8')) as WorkItem[];
        await execute(work, 1, 'worker');
        return;
    }
    const started = performance.now();
    retainRunInputs();
    let sweepPlanned = 0, sweepCompleted = 0;
    const only = PLAN.only ?? undefined;
    const scenarios = WALK_SCENARIOS.filter(entry => PLAN.scenarioIds.includes(entry.id));
    const initial = await execute(scenarios.map(entry => ({ baseline: entry.id })), jobs, 'full');
    const results = initial.results, findings = initial.findings;
    writeReport(results, findings);
    if (PLAN.runSweep) {
        const baselineIds = ['clean-pass', 'document-only', 'security-refactor-pass'];
        const missing = baselineIds.filter(id => !results.some(result => result.scenarioId === id));
        const extra = await execute(missing.map(baseline => ({ baseline })), jobs, 'baselines');
        results.push(...extra.results); findings.push(...extra.findings);
        const seed = Number(process.env.GARDA_SYNTHETIC_SEED ?? 0x6a726461);
        assert.ok(Number.isSafeInteger(seed) && seed >= 0 && seed <= 0xffffffff, 'Seed must be an unsigned 32-bit integer');
        const baselines = baselineIds.map(id => ({ scenario: WALK_SCENARIOS.find(entry => entry.id === id)!, result: results.find(result => result.scenarioId === id)! }));
        for (const baseline of baselines) assert.equal(baseline.result.outcome, 'done', 'Sweep baseline must reach DONE: ' + baseline.scenario.id);
        const retained = process.env.GARDA_SYNTHETIC_WALK_REPLAY_MANIFEST;
        if (retained) assert.ok(only?.length && only.every(id => id.startsWith('sweep-')),
            'A retained manifest requires an explicit selection of sweep IDs');
        const sweep = retained ? replaySweepScenarios(baselines,
            JSON.parse(fs.readFileSync(path.resolve(retained), 'utf8')) as Array<SweepInjection & { id: string }>, only!, seed)
            : buildSweepScenarios(baselines, seed);
        fs.writeFileSync(path.join(REPORT_ROOT, 'sweep-applicability.json'), JSON.stringify(baselines.map(entry => ({ baseline: entry.scenario.id, steps: sweepApplicability(entry.result) })), null, 2));
        fs.writeFileSync(path.join(REPORT_ROOT, 'sweep-manifest.json'), JSON.stringify(sweep.map(entry => ({ id: entry.id, ...entry.injection })), null, 2));
        const requestedKinds = PLAN.disturbance?.split(',') ?? [];
        const selected = sweep.filter(entry => (!only || only.includes(entry.id))
            && matchesDisturbanceSelection(PLAN.disturbance, entry.injection!.disturbances.map(disturbance => disturbance.kind)));
        sweepPlanned = selected.length;
        assert.deepEqual(only?.filter(id => id.startsWith('sweep-') && !selected.some(entry => entry.id === id)) ?? [], [], 'Unknown sweep replay; use the seed and ID from its manifest');
        for (const kind of requestedKinds) assert.ok(selected.some(entry => entry.injection!.disturbances.some(disturbance => disturbance.kind === kind)),
            'No sweep variant has disturbance ' + kind);
        const families = new Map<string, WorkItem>();
        for (const entry of selected) {
            const injection = entry.injection!, key = injection.baseline + ':' + injection.step;
            const item = families.get(key) ?? { baseline: injection.baseline, variants: [] };
            item.variants!.push({ id: entry.id, injection }); families.set(key, item);
        }
        const disturbed = await execute([...families.values()], jobs, 'sweep');
        results.push(...disturbed.results); findings.push(...disturbed.findings);
        sweepCompleted = disturbed.results.filter(result => !result.checkpointControl).length;
        assert.equal(sweepCompleted, selected.length, 'Every sweep variant must report its outcome');
    }
    const report = writeReport(results, findings);
    const allFindings = [...findings, ...anomalyFindings(report.anomalies)];
    if (LEVEL !== 'sample' && !only && !PLAN.disturbance) {
        allFindings.push(...report.coverage.unaccounted.map(id => ({ layer: 'walk' as const, kind: 'contract' as const,
            id: 'walk:uncovered:' + id, summary: 'Source route neither reached nor explained: ' + id,
            detail: { route: id, step: null, replay: 'GARDA_SYNTHETIC_WALK_LEVEL=' + LEVEL } })));
        assert.deepEqual(report.coverage.invalidExemptions, [], 'Invalid coverage exemptions');
    }
    writeReport(results, allFindings);
    fs.writeFileSync(path.join(REPORT_ROOT, 'run.json'), JSON.stringify({ level: LEVEL, jobs, elapsedMs: performance.now() - started,
        quiet: process.env.GARDA_SYNTHETIC_WALK_QUIET === '1',
        scenarios: results.length, steps: report.executedSteps, findings: allFindings.length, warnings: report.anomalies.filter(entry => entry.severity === 'warning').length,
        partialSelection: !!only || !!PLAN.disturbance, disturbance: PLAN.disturbance, sweepPlanned, sweepCompleted }, null, 2));
    console.log('Navigator walk report: ' + REPORT_ROOT);
    const known = JSON.parse(fs.readFileSync(path.resolve('tests/node/synthetic/known-walk-findings.json'), 'utf8')) as Array<{ id: string }>;
    const unexplained = allFindings.filter(entry => !known.some(item => item.id === entry.id));
    assert.equal(unexplained.length, 0, unexplained.length + ' findings; full evidence: ' + REPORT_ROOT + '\n'
        + unexplained.slice(0, 20).map(entry => entry.id + ': ' + entry.summary).join('\n'));
});
