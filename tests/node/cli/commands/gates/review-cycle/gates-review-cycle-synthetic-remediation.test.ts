import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { readKnownFindings } from '../../../../../../scripts/node-foundation/synthetic/stand';
import {
    generateScenario,
    isExplainedByKnownPathFinding,
    runScenario,
    type EngineScenario
} from '../../../../synthetic/engine/remediation-engine';

// Sample of the synthetic remediation engine (tests/node/synthetic/README.md); the long random run is separate.
const DATA_ROOT = path.resolve('tests/node/synthetic');
const SAMPLE_SEEDS = [11, 23, 37, 41, 53, 67, 79, 83];

function readJson<T>(relativePath: string): T {
    return JSON.parse(fs.readFileSync(path.join(DATA_ROOT, relativePath), 'utf8')) as T;
}

test('engine corpus scenarios of fixed remediation defects stay green', { timeout: 300_000 }, () => {
    const files = fs.readdirSync(path.join(DATA_ROOT, 'corpus-engine')).filter((name) => name.endsWith('.json')).sort();
    const entries = files.flatMap((name) => readJson<Array<{ note: string; scenario: EngineScenario }>>(path.join('corpus-engine', name)));
    assert.ok(entries.length > 0);
    for (const entry of entries) {
        const result = runScenario(entry.scenario);
        assert.deepEqual(result.findings.map((finding) => `${finding.id}: ${finding.summary}`), [],
            `${entry.scenario.id}: ${JSON.stringify(result.observed)}`);
    }
});

test('known engine findings still reproduce, so their entries are not stale', { timeout: 300_000 }, () => {
    const knownIds = readKnownFindings(DATA_ROOT).map((entry) => entry.id);
    const reproductions = readJson<Array<{ finding_id: string; scenario: EngineScenario }>>('known-engine-scenarios.json');
    const engineKnownIds = knownIds.filter((id) => id.startsWith('engine:'));
    assert.deepEqual([...new Set(reproductions.map((entry) => entry.finding_id))].sort(), [...engineKnownIds].sort(),
        'every known engine finding needs a reproduction and every reproduction a known finding');
    for (const entry of reproductions) {
        const ids = runScenario(entry.scenario).findings.map((finding) => finding.id);
        assert.ok(ids.includes(entry.finding_id), `${entry.scenario.id} no longer reproduces ${entry.finding_id}: ${ids.join(', ')}`);
    }
});

test('sampled engine scenarios report only known findings', { timeout: 300_000 }, () => {
    const knownIds = readKnownFindings(DATA_ROOT).map((entry) => entry.id);
    const unexplained = SAMPLE_SEEDS.flatMap((seed) => {
        const scenario = generateScenario(seed);
        return runScenario(scenario).findings
            .filter((finding) => !knownIds.includes(finding.id) && !isExplainedByKnownPathFinding(scenario, knownIds))
            .map((finding) => `seed ${seed}: ${finding.kind} ${finding.id}: ${finding.summary}`);
    });
    assert.deepEqual(unexplained, []);
});
