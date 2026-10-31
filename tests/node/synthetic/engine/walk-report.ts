import type { StandFinding } from '../../../../scripts/node-foundation/synthetic/model';
import type { WalkResult, WalkStep } from './navigator-walk';

const EVENT_BUCKET_SIZE = 50;

interface GrowthBucket {
    scenario: string;
    route: string;
    taskEvents: string;
    calls: number;
    wallMedianMs: number | null;
    coreMedianMs: number;
    outsideCoreMedianMs: number | null;
    phases: Array<{ phase: string; averageMs: number }>;
}

export interface WalkReport {
    scenarios: Array<{ id: string; outcome: string; steps: number; taskEvents: number; reviews: string[] }>;
    measurement: string;
    journals: Array<{ path: string; scenario: string; taskEvents: number }>;
    growth: GrowthBucket[];
    findings: StandFinding[];
}

function median(values: number[]): number {
    const sorted = [...values].sort((left, right) => left - right);
    return sorted.length ? Math.round(sorted[Math.floor(sorted.length / 2)]) : 0;
}

function growthFor(result: WalkResult): GrowthBucket[] {
    const buckets = new Map<string, WalkStep[]>();
    for (const step of result.steps) {
        const route = (step.gate ?? '(done)') + (step.diagnostic?.review_lane ? '/' + step.diagnostic.review_lane : '');
        const key = Math.floor(step.taskEvents / EVENT_BUCKET_SIZE) + '|' + route;
        buckets.set(key, [...buckets.get(key) ?? [], step]);
    }
    return [...buckets.entries()].map(([key, steps]) => {
        const [bucket, route] = key.split('|');
        const phases = new Map<string, number>();
        for (const step of steps) {
            const timing = step.diagnostic?.timing as { phases_ms?: Record<string, number> } | null;
            for (const [phase, ms] of Object.entries(timing?.phases_ms ?? step.measurement?.phases_ms ?? {})) {
                if (phase !== 'total') phases.set(phase, (phases.get(phase) ?? 0) + ms);
            }
        }
        const diagnostics = steps.flatMap((step) => step.diagnostic ? [step.diagnostic] : []);
        return {
            scenario: result.scenarioId, route,
            taskEvents: Number(bucket) * EVENT_BUCKET_SIZE + '-' + ((Number(bucket) + 1) * EVENT_BUCKET_SIZE - 1),
            calls: steps.length,
            wallMedianMs: diagnostics.length ? median(diagnostics.map((entry) => entry.wall_ms)) : null,
            coreMedianMs: median(steps.map((step) => step.diagnostic?.core_ms ?? step.navigatorMs)),
            outsideCoreMedianMs: diagnostics.length ? median(diagnostics.map((entry) => entry.outside_core_ms!)) : null,
            phases: [...phases.entries()].sort((left, right) => right[1] - left[1]).slice(0, 5)
                .map(([phase, ms]) => ({ phase, averageMs: Math.round(ms / steps.length) }))
        };
    });
}

export function buildWalkReport(results: readonly WalkResult[], findings: StandFinding[]): WalkReport {
    return {
        scenarios: results.map((result) => ({
            id: result.scenarioId, outcome: result.outcome, steps: result.steps.length, taskEvents: result.events.length,
            reviews: result.reviews.map((review) => review.lane + ':' + review.mode)
        })),
        measurement: results.some((result) => result.steps.some((step) => step.diagnostic))
            ? 'real process, runDiagnostics journal; phases are inclusive and must not be summed'
            : 'in-process only; startup and shutdown are not measured',
        journals: results.flatMap((result) => result.steps.flatMap((step) => step.diagnostic
            ? [{ path: step.diagnostic.stdout_file.replace(/\.stdout\.txt$/u, '.json'),
                scenario: result.scenarioId, taskEvents: step.taskEvents }] : [])),
        growth: results.flatMap(growthFor), findings
    };
}

export function renderWalkReport(report: WalkReport): string {
    return [
        '# Synthetic navigator walk', '', report.measurement, '',
        '| Scenario | Outcome | Steps | Task events | Reviews |',
        '|---|---|---:|---:|---|',
        ...report.scenarios.map((entry) => '| ' + [entry.id, entry.outcome, entry.steps, entry.taskEvents, entry.reviews.join(' ')].join(' | ') + ' |'),
        '', '## Growth by task events and route', '',
        'Raw process timings, output, state hashes and runtime identity remain in the recorder journals linked by navigator-walk.json. These buckets add the event counts the recorder does not know. Compare the same scenario and route; different routes and states are not interchangeable.', '',
        '| Scenario | Route/lane | Task events | Calls | Wall/core/outside core median, ms | Inclusive phases, average ms |',
        '|---|---|---|---:|---|---|',
        ...report.growth.map((entry) => '| ' + [entry.scenario, entry.route, entry.taskEvents, entry.calls,
            [entry.wallMedianMs ?? 'unmeasured', entry.coreMedianMs, entry.outsideCoreMedianMs ?? 'unmeasured'].join(' / '),
            entry.phases.map((phase) => phase.phase + ' ' + phase.averageMs).join(', ')].join(' | ') + ' |'),
        '', '## Findings', '',
        ...(report.findings.length ? report.findings.map((finding) => '- ' + finding.kind + ' ' + finding.id + ': ' + finding.summary) : ['None.']), ''
    ].join('\n');
}
