import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { StandFinding } from '../../../scripts/node-foundation/synthetic/model';
import { compareWalk, createWalkTemplate, walkTask, type WalkResult } from './engine/navigator-walk';
import { buildWalkReport, renderWalkReport } from './engine/walk-report';
import { WALK_SCENARIOS } from './engine/walk-scenarios';

// The release run of the navigator walk (tests/node/synthetic/README.md); the normal suite runs a sample.
const REPORT_ROOT = process.env.GARDA_SYNTHETIC_WALK_REPORT || fs.mkdtempSync(path.join(os.tmpdir(), 'garda-walk-report-'));

function writeWalkReport(results: readonly WalkResult[], findings: StandFinding[]): void {
    const report = buildWalkReport(results, findings);
    fs.writeFileSync(path.join(REPORT_ROOT, 'navigator-walk.json'), JSON.stringify(report, null, 2) + '\n');
    fs.writeFileSync(path.join(REPORT_ROOT, 'navigator-walk.md'), renderWalkReport(report));
    fs.writeFileSync(path.join(REPORT_ROOT, 'navigator-walk-traces.json'), JSON.stringify(results.map((result) => ({
        id: result.scenarioId, outcome: result.outcome, detail: result.detail,
        restarts: result.events.filter((event) => event.type === 'REVIEW_CYCLE_RESTARTED').map((event) => {
            const decision = event.details.authoritative_review_decision as { category?: string; lane_decisions?: Array<Record<string, unknown>> } | undefined;
            return { category: decision?.category, lanes: decision?.lane_decisions?.map((lane) => [lane.review_type, lane.mode, lane.invalidated, lane.reason_code, String(lane.reason).slice(0, 300)]) };
        }),
        steps: result.steps.map((step) => ({
            gate: step.gate, status: step.status, exit: step.exitCode, command: step.command,
            reason: step.reason.slice(0, 600), output: step.output.slice(-600)
        }))
    })), null, 1) + '\n');
}

// The walk shifts the global clock, so scenarios share a process only one at a time; parallel runs need processes.
async function walkInProcesses(ids: readonly string[], jobs: number): Promise<void> {
    const runs = Array.from({ length: jobs }, (_, job) => {
        const report = path.join(REPORT_ROOT, 'job-' + job);
        const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
        const child = spawn(process.execPath, ['--test', __filename], { stdio: 'ignore', windowsHide: true, env: {
            ...env, GARDA_SYNTHETIC_WALK_JOBS: '1', GARDA_SYNTHETIC_WALK_REPORT: report,
            GARDA_SYNTHETIC_WALK_ONLY: ids.filter((_id, index) => index % jobs === job).join(',')
        } });
        return new Promise<{ code: number | null; report: string }>((resolve) => {
            child.on('close', (code) => resolve({ code, report }));
        });
    });
    const failed = (await Promise.all(runs)).filter((run) => run.code !== 0).map((run) => run.report);
    console.log('Navigator walk reports: ' + REPORT_ROOT);
    assert.deepEqual(failed, []);
}

test('every synthetic task reaches DONE through the navigator with the expected reviews', { timeout: 3_600_000, concurrency: false }, async () => {
    const only = process.env.GARDA_SYNTHETIC_WALK_ONLY?.split(',');
    const scenarios = WALK_SCENARIOS.filter((scenario) => !only || only.includes(scenario.id));
    const jobs = Math.min(Number(process.env.GARDA_SYNTHETIC_WALK_JOBS) || 1, scenarios.length);
    if (jobs > 1) {
        await walkInProcesses(scenarios.map((scenario) => scenario.id), jobs);
        return;
    }
    const known = (JSON.parse(fs.readFileSync(path.resolve('tests/node/synthetic/known-walk-findings.json'), 'utf8')) as Array<{ id: string }>).map((entry) => entry.id);
    const template = await createWalkTemplate(path.resolve('.'));
    const results: WalkResult[] = [];
    const findings: StandFinding[] = [];
    fs.mkdirSync(REPORT_ROOT, { recursive: true });
    try {
        for (const scenario of scenarios) {
            const result = await walkTask(template, scenario);
            results.push(result);
            findings.push(...compareWalk(scenario, result));
            // A long run keeps what it found even when it is stopped.
            writeWalkReport(results, findings);
        }
    } finally {
        fs.rmSync(template, { recursive: true, force: true });
    }
    console.log('Navigator walk report: ' + REPORT_ROOT);
    assert.deepEqual(findings.map((finding) => finding.id + ': ' + finding.summary).filter((line) => !known.includes(line.split(': ')[0])), []);
});
