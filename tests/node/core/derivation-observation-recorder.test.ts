import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
    executeClosedObservationPlan, UnrecordedDerivationIoError, withClosedDerivationIoGuard
} from '../../../src/core/derivation-observation-recorder';
import { createInvocationReadMemoKey, memoizeInvocationRead, withInvocationReadObservation } from '../../../src/core/invocation-read-observation';
import { readInvocationFileContent, readInvocationPathObservation } from '../../../src/core/invocation-file-observation';
import { readInvocationFilteredDirectoryNames } from '../../../src/core/invocation-enumeration-observation';
import { withInvocationGitReadObservation } from '../../../src/core/invocation-git-observation';
import { withNextStepMeasurement, type NextStepMeasurement } from '../../../src/core/next-step-measurement';
import { parseObservedQualityArtifactJson, readReviewValidationBytes } from '../../../src/gates/review-context/review-validation-invocation';
import { readReviewContextTrustBoundaryAnalysis } from '../../../src/gates/review-context/review-context-trust-boundary-analysis';
import { resolveDefaultQualityChecklistArtifactPath } from '../../../src/gates/quality-checklist';

function temporary<T>(callback: (root: string) => T): T {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-q4-recorder-'));
    try { return callback(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('closed derivations reject native I/O outside an observation adapter', () => temporary(root => {
    const target = path.join(root, 'data.txt'); fs.writeFileSync(target, 'value');
    assert.throws(() => withClosedDerivationIoGuard(() => fs.readFileSync(target)), UnrecordedDerivationIoError);
    assert.throws(() => withClosedDerivationIoGuard(() => fs.realpathSync.native(root)), /fs\.realpathSync\.native/u);
    assert.throws(() => withClosedDerivationIoGuard(() => childProcess.spawnSync(process.execPath, ['-e', '0'])),
        /child_process\.spawnSync/u);
    assert.equal(fs.readFileSync(target, 'utf8'), 'value');
}));

test('memo hits preserve the original error and keep warmed file dependencies', () => temporary(root => {
    const target = path.join(root, 'data.txt'); fs.writeFileSync(target, 'value');
    const key = createInvocationReadMemoKey<never>('failed-child');
    const original = new Error('cached');
    let builds = 0;
    assert.throws(() => withInvocationReadObservation(() => {
        const read = () => memoizeInvocationRead(key, '', () => {
            builds++;
            readInvocationFileContent(target);
            throw original;
        }).value;
        assert.throws(read, error => error === original);
        assert.throws(read, error => error === original);
        fs.writeFileSync(target, 'changed');
    }), /Invocation file observation changed/u);
    assert.equal(builds, 1);
}));

test('an absent path becoming present invalidates its invocation', () => temporary(root => {
    const target = path.join(root, 'receipt.json');
    assert.throws(() => withInvocationReadObservation(() => {
        readInvocationPathObservation(target);
        fs.writeFileSync(target, '{}');
    }), /Invocation file observation changed/u);
}));

test('filtered enumeration binds exactly the consumed name set and order contract', () => temporary(root => {
    fs.writeFileSync(path.join(root, 'receipt-a.json'), '{}');
    const read = () => readInvocationFilteredDirectoryNames(root, { prefix: 'receipt-', suffix: '.json', sort: true });
    withInvocationReadObservation(() => {
        assert.deepEqual(read(), ['receipt-a.json']);
        fs.writeFileSync(path.join(root, 'unrelated.txt'), 'ignored');
    });
    assert.throws(() => withInvocationReadObservation(() => {
        read();
        fs.writeFileSync(path.join(root, 'receipt-b.json'), '{}');
    }), /Invocation filtered directory enumeration changed/u);
}));

test('readonly process observations validate the captured output bytes at invocation exit', () => temporary(root => {
    childProcess.execFileSync('git', ['init', '--quiet', root]);
    childProcess.execFileSync('git', ['config', 'fixture.observation', 'before'], { cwd: root });
    assert.throws(() => withInvocationGitReadObservation(() => withInvocationReadObservation(() => {
        const value = childProcess.execFileSync('git', ['config', '--get', 'fixture.observation'], { cwd: root, encoding: 'utf8' });
        assert.equal(value.trim(), 'before');
        childProcess.execFileSync('git', ['config', 'fixture.observation', 'after'], { cwd: root });
    })), /Git.*changed/iu);
}));

test('closed plans reject getters without evaluating them', () => {
    let getters = 0;
    const value = { get hidden() { getters++; return 'secret'; } };
    assert.throws(() => executeClosedObservationPlan({ operation: 'copy-json', value }), /data-only inputs/u);
    assert.equal(getters, 0);
    assert.deepEqual(executeClosedObservationPlan({ operation: 'json-parse', text: '{"answer":42}' }), { answer: 42 });
});

test('fixed quality JSON seam reuses a real parse and retains warmed file dependencies', () => temporary(root => {
    const target = path.join(root, 'quality.json');
    const bytes = Buffer.from('{"task_id":"T-closed","rules":[]}');
    const parsed = { task_id: 'T-closed', rules: [] };
    fs.writeFileSync(target, bytes);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    let measured: NextStepMeasurement | undefined;
    withNextStepMeasurement(() => withInvocationReadObservation(() => {
        const first = readReviewValidationBytes(target);
        assert.deepEqual(parseObservedQualityArtifactJson(target, first, sha256), parsed);
        assert.deepEqual(parseObservedQualityArtifactJson(target, first, sha256), parsed);
        assert.throws(() => parseObservedQualityArtifactJson(target, first, '0'.repeat(64)), /bytes differ/u);
    }), value => { measured = value; });
    assert.equal(measured?.work['derive:closed_quality_json_parse'], 1);
    assert.throws(() => withInvocationReadObservation(() => {
        assert.deepEqual(parseObservedQualityArtifactJson(target, bytes, sha256), parsed);
        fs.writeFileSync(target, '{"task_id":"forged","rules":[]}');
    }), /Invocation file observation changed/u);
}));

test('real quality analysis invokes the fixed artifact parse without suppressing invalid evidence', () => temporary(root => {
    const taskId = 'T-q4-quality';
    const artifact = resolveDefaultQualityChecklistArtifactPath(root, taskId);
    fs.mkdirSync(path.dirname(artifact), { recursive: true }); fs.writeFileSync(artifact, '{}');
    let measured: NextStepMeasurement | undefined;
    const analysis = withNextStepMeasurement(() => withInvocationReadObservation(() =>
        readReviewContextTrustBoundaryAnalysis({ repoRoot: root, taskId, preflightSha256: 'a'.repeat(64),
            preflight: { triggers: { security: true }, changed_files: [] } })), value => { measured = value; });
    assert.equal(analysis.status, 'invalid');
    assert.ok(analysis.violations.length > 0);
    assert.equal(measured?.work['derive:closed_quality_json_parse'], 1);
}));
