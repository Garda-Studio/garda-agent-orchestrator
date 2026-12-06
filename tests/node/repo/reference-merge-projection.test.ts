import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { compactWalkResult } from '../synthetic/engine/walk-merge-records';
import { WalkRunStore } from '../synthetic/engine/walk-run-store';
import { judgeWalk } from '../synthetic/engine/walk-verdict';
import { retainWalkEvidence } from '../synthetic/engine/walk-report';
import { platformCounterBaseline } from '../synthetic/engine/walk-platform-baselines';
import { analyzeWalkMetrics, verdictResult, type CounterBaseline } from '../synthetic/engine/walk-metrics';
import type { WalkResult } from '../synthetic/engine/navigator-walk';

test('bounded merge preserves the complete verdict including paired counters, growth, spikes and negative controls', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-merge-projection-'));
    try {
        const records: WalkResult[] = ['clean-pass', 'document-only', 'security-refactor-pass'].map((scenarioId, scenario) => ({
            scenarioId, outcome: 'done', detail: 'retained detail', reviews: [{ lane: 'code', mode: 'FULL' }],
            reviewsByLane: { code: 1 }, events: [{ type: 'POLICY_APPLIED', details: { policy_sha256: 'a'.repeat(64) } },
                { type: 'PREFLIGHT_CLASSIFIED', details: { required_reviews: { code: true, test: false }, scope_sha256: 'b'.repeat(64) } }],
            steps: [0, 1, 2, 3].map(index => ({ index, gate: 'compile-gate', status: 'BLOCKED',
                route: 'BLOCKED/compile-gate', counterState: scenario > 0 ? 'unit-unmeasured' : undefined,
                routes: ['source:route'], navigatorMs: scenario === 1 ? 2000 : index === 3 ? 9000 : 10,
                coreMs: index + 1, outsideCoreMs: scenario, command: 'node cli gate compile-gate', commandMs: 0,
                exitCode: 0, taskEvents: index * 50, workspaceSha256: '', output: 'diagnostic bytes'.repeat(1000), reason: 'reason',
                timelineInput: { files: ['T.jsonl'], events: index * 50, bytes: 100, envelopeBytes: 10 },
                measurement: { phases_ms: { total: index + 1, ...scenario ? { scope: index * 3 } : {} }, io: { statSync: { count: index + 1, total_ms: 2, max_ms: 2, throws: 0 } },
                    work: { 'payload_read:C:/tmp/garda-walk-unit/artifact.json': index + 1, timeline_parse: 1,
                        ...scenario ? { timeline_verify: 1 } : {},
                        'subprocess_timeout:icacls.exe': index === 0 ? 1 : 0,
                        'process:sync:icacls.exe:hash': 3, 'acl_probe:initial:C:/tmp/reviews': 1,
                        'acl_probe:initial:C:/tmp/reviews/a.json': 1, 'acl_probe:final:C:/tmp/reviews': 1,
                        'acl_probe:final:C:/tmp/reviews/a.json': 1, 'acl_batch_probe:initial:C:/tmp/reviews': 1,
                        'acl_batch_hit:initial': 2 } },
                effectResult: { gate: 'compile-gate', status: 'BLOCKED', route: 'BLOCKED/compile-gate', routes: [], reason: 'effect' } }))
        }));
        records[1].nativeBudget = { ...records[1], steps: records[1].steps.slice(1) };
        records[2].trackedFiles = 12; // projectSize reads this record's complete route rows
        const store = new WalkRunStore(root, 'unit'), baseline = platformCounterBaseline(path.resolve('.'));
        for (const result of records) store.save({ result, findings: [] });
        const digests = records.map(result => store.readSealed(result.scenarioId)!.digest);
        // The merge reads each authenticated record once and keeps only its compact form and retained reductions.
        const compact = records.map(result => {
            const raw = verdictResult(store.readSealed(result.scenarioId)!.record.result), reduced = compactWalkResult(raw);
            retainWalkEvidence(reduced, raw, baseline);
            return reduced;
        });
        const ordinary = judgeWalk(records.map(verdictResult), [], 'full', true);
        const bounded = judgeWalk(compact, [], 'full', true, true);
        assert.deepEqual(bounded, ordinary);
        // The same verdict as bounded judging of the complete authenticated records (the former lazy replay).
        assert.deepEqual(bounded, judgeWalk(records.map(verdictResult), [], 'full', true, true));
        assert.ok(bounded.findings.length, 'bad counters must remain red');
        assert.throws(() => judgeWalk([compact[0], { ...records[1],
            nativeBudget: { ...records[1], scenarioId: records[0].scenarioId } }], [], 'full', true, true),
        /Duplicate metric scenario identity/u, 'a forged paired identity cannot split one growth cohort across inputs');
        // Omitted payloads refuse to be read, and a reducer without retained evidence cannot judge a compact record.
        assert.throws(() => compact[0].steps[0].output, /omits step[.]output/u);
        assert.throws(() => compact[0].events[0].details.policy_sha256, /omits event[.]details[.]policy_sha256/u);
        assert.deepEqual(compact[0].events[1].details.required_reviews, { code: true, test: false });
        assert.throws(() => compact[0].events[1].details.scope_sha256, /omits event[.]details[.]scope_sha256/u);
        const quiet = process.env.GITHUB_ACTIONS !== 'true' && process.env.GARDA_SYNTHETIC_WALK_QUIET === '1';
        assert.throws(() => analyzeWalkMetrics([compact[0]], baseline, quiet).routes[0].counters, /omits route metrics[.]counters/u);
        assert.throws(() => analyzeWalkMetrics([compactWalkResult(verdictResult(records[0]))], baseline, false), /omits measurement[.]work/u);
        assert.throws(() => analyzeWalkMetrics([compact[0]], { ...baseline, provenance: 'another baseline' }, false), /another counter baseline/u);
        // A later change to a sealed record changes its content digest, which the merge compares to the shard index.
        store.save({ result: { ...records[0], detail: 'tampered' }, findings: [] });
        assert.notEqual(store.readSealed(records[0].scenarioId)!.digest, digests[0]);
        assert.equal(store.readSealed(records[1].scenarioId)!.digest, digests[1]);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a paired timeout never grants slack for another native ACL acquisition', () => {
    const route = 'BLOCKED/compile-gate';
    const baseline: CounterBaseline = { schema: 1, provenance: 'independent subject ceiling control', routes: {
        [route]: { 'subprocess:icacls.exe': { expected: 20, tolerance: 0, constantWithEvents: true } }
    } };
    const trace = (processes: number): WalkResult => ({ scenarioId: 'acl-retry-control', outcome: 'done', detail: '',
        events: [], reviews: [], reviewsByLane: {}, steps: [{ index: 0, gate: 'compile-gate', status: 'BLOCKED', route,
            command: '', navigatorMs: 1, commandMs: 0, exitCode: 0, taskEvents: 0, output: '', reason: '', workspaceSha256: '',
            measurement: { phases_ms: {}, work: { 'process:spawnSync:icacls.exe:control': processes,
                'subprocess_timeout:icacls.exe': 1, 'acl_batch_probe:initial:/tmp/reviews': 1, 'acl_batch_hit:initial': 2,
                'acl_probe:initial:/tmp/reviews': 1, 'acl_probe:initial:/tmp/reviews/a.json': 1,
                'acl_probe:final:/tmp/reviews': 1, 'acl_probe:final:/tmp/reviews/a.json': 1 } } }] });
    for (const bounded of [false, true]) {
        assert.deepEqual(analyzeWalkMetrics([trace(4)], baseline, false, bounded).anomalies.filter(row => row.severity === 'failure'), []);
        const excess = analyzeWalkMetrics([trace(5)], baseline, false, bounded).anomalies
            .filter(row => row.metric === 'subprocess:icacls.exe/subjects');
        assert.equal(excess.length, 1, 'route slack cannot absorb an extra subject acquisition');
        assert.equal(excess[0].observed, 5);
        assert.equal(excess[0].limit, 4);
    }
});
