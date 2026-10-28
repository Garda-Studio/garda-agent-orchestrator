import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createInvocationReadMemoKey, withInvocationReadObservation } from '../../../../src/core/invocation-read-observation';
import { describeProcessInputs, withNextStepMeasurement, type NextStepMeasurement } from '../../../../src/core/next-step-measurement';
import { validationDigest } from '../../../../src/core/project-validation-identity';
import { describeReviewValidationOptions, readDescribedReviewValidationNode, readReviewValidationNode, readReviewValidationContentDigest } from '../../../../src/gates/review-context/review-validation-invocation';
import { readReviewContextTrustBoundaryAnalysis } from '../../../../src/gates/review-context/review-context-trust-boundary-analysis';

test('described and ordinary review nodes share exact input semantics and isolated mutable results', () => {
    const key = createInvocationReadMemoKey<{ values: number[] }>('described-node-test');
    const input = { nested: { value: 1 } };
    let builds = 0;
    const build = () => { builds++; return { values: [input.nested.value] }; };
    withInvocationReadObservation(() => {
        const first = readReviewValidationNode(key, () => input, build);
        first.values.push(99);
        assert.deepEqual(readDescribedReviewValidationNode(key, describeProcessInputs(input), build), { values: [1] });
        assert.equal(builds, 1);
        input.nested.value = 2;
        assert.deepEqual(readDescribedReviewValidationNode(key, describeProcessInputs(input), build), { values: [2] });
        assert.equal(builds, 2);
    });
    withInvocationReadObservation(() => assert.deepEqual(readReviewValidationNode(key, () => input, build), { values: [2] }));
    assert.equal(builds, 3, 'descriptions do not retain results across invocations');
});

test('described nodes preserve descriptor, primitive and array-hole distinctions', () => {
    const key = createInvocationReadMemoKey<number>('descriptor-distinctions');
    const hidden = Object.defineProperty({}, 'value', { value: 1, enumerable: false });
    const inputs: unknown[] = [0, -0, null, undefined, [], Array(1), [undefined], { value: 1 }, hidden];
    let builds = 0;
    withInvocationReadObservation(() => {
        for (const input of inputs) {
            const expected = ++builds;
            const first = readDescribedReviewValidationNode(key, describeProcessInputs(input), () => expected);
            assert.equal(first, expected);
            assert.equal(readReviewValidationNode(key, () => input, () => -1), expected);
        }
    });
});

test('opaque review descriptions never invoke hooks or seed cached results', () => {
    const key = createInvocationReadMemoKey<number>('opaque-node');
    let getterReads = 0, proxyTraps = 0, serializationCalls = 0;
    const accessor = { get value() { getterReads++; return getterReads; }, toJSON() { serializationCalls++; } };
    const proxy = new Proxy({ value: 1 }, { ownKeys() { proxyTraps++; throw new Error('proxy enumeration'); } });
    withInvocationReadObservation(() => {
        for (let i = 0; i < 2; i++) {
            const description = describeReviewValidationOptions(accessor);
            assert.equal(description.opaque, true);
            assert.equal(getterReads, i);
            assert.equal(readDescribedReviewValidationNode(key, description, () => accessor.value), i + 1);
            assert.equal(describeReviewValidationOptions(proxy).opaque, true);
        }
    });
    assert.equal(proxyTraps, 0);
    assert.equal(serializationCalls, 0);
});

test('quality option keys and results follow cwd changes with the same relative root', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-review-key-cwd-'));
    const first = path.join(root, 'first'), second = path.join(root, 'second'), previous = process.cwd();
    const driveRoot = path.parse(root).root;
    const previousDriveDirectory = process.platform === 'win32' ? path.resolve(driveRoot.slice(0, 2) + '.') : undefined;
    fs.mkdirSync(first); fs.mkdirSync(second);
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const options = { repoRoot: '.', taskId: 'T-KEY-CWD', preflightSha256: 'a'.repeat(64), preflight: { triggers: { security: true } } };
    try {
        process.chdir(first);
        const firstDescription = describeReviewValidationOptions(options), firstNative = readReviewContextTrustBoundaryAnalysis(options);
        process.chdir(second);
        const secondDescription = describeReviewValidationOptions(options), secondNative = readReviewContextTrustBoundaryAnalysis(options);
        assert.notEqual(firstDescription.text, secondDescription.text);
        assert.notDeepEqual(firstNative, secondNative);
        withInvocationReadObservation(() => {
            process.chdir(first);
            assert.deepEqual(readReviewContextTrustBoundaryAnalysis(options), firstNative);
            process.chdir(second);
            assert.deepEqual(readReviewContextTrustBoundaryAnalysis(options), secondNative);
            process.chdir(first);
            assert.deepEqual(readReviewContextTrustBoundaryAnalysis(options), firstNative);
        });
    } finally {
        if (previousDriveDirectory) process.chdir(fs.existsSync(previousDriveDirectory) ? previousDriveDirectory : driveRoot);
        process.chdir(previous);
    }
});

test('quality inputs retain nested mutations even when claimed hashes stay unchanged', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-review-key-mutation-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const options = { repoRoot: root, taskId: 'T-KEY-MUTATION', preflightSha256: 'a'.repeat(64), preflight: { triggers: {} as Record<string, boolean> } };
    const expectedInitial = readReviewContextTrustBoundaryAnalysis(options);
    options.preflight.triggers.security = true;
    const expectedChanged = readReviewContextTrustBoundaryAnalysis(options);
    assert.notDeepEqual(expectedInitial, expectedChanged);
    delete options.preflight.triggers.security;
    withInvocationReadObservation(() => {
        assert.deepEqual(readReviewContextTrustBoundaryAnalysis(options), expectedInitial);
        options.preflight.triggers.security = true;
        assert.deepEqual(readReviewContextTrustBoundaryAnalysis(options), expectedChanged);
    });
});

test('quality option keys follow Windows per-drive directories even when cwd is unchanged', { skip: process.platform !== 'win32' }, t => {
    const previous = process.cwd(), drive = path.parse(os.tmpdir()).root.slice(0, 2);
    if (path.parse(previous).root.slice(0, 2).toLowerCase() === drive.toLowerCase()) {
        t.skip('requires the test runtime and temporary directories on different drives');
        return;
    }
    const previousDriveDirectory = path.resolve(drive + '.');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'garda-review-key-drive-'));
    const first = path.join(root, 'first'), second = path.join(root, 'second');
    fs.mkdirSync(first); fs.mkdirSync(second);
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const options = { repoRoot: drive + '.', taskId: 'T-KEY-DRIVE', preflightSha256: 'a'.repeat(64), preflight: { triggers: { security: true } } };
    const select = (directory: string) => { process.chdir(directory); process.chdir(previous); };
    try {
        select(first);
        const firstDescription = describeReviewValidationOptions(options), firstNative = readReviewContextTrustBoundaryAnalysis(options);
        select(second);
        const secondDescription = describeReviewValidationOptions(options), secondNative = readReviewContextTrustBoundaryAnalysis(options);
        assert.notEqual(firstDescription.text, secondDescription.text);
        assert.notDeepEqual(firstNative, secondNative);
        withInvocationReadObservation(() => {
            select(first);
            assert.deepEqual(readReviewContextTrustBoundaryAnalysis(options), firstNative);
            select(second);
            assert.deepEqual(readReviewContextTrustBoundaryAnalysis(options), secondNative);
        });
    } finally { select(fs.existsSync(previousDriveDirectory) ? previousDriveDirectory : path.parse(root).root); }
});

test('retained preflight digests follow exact changed bytes and preserve native JSON errors', () => {
    const bytes = Buffer.from('{"value":1}'), invalid = Buffer.from('{');
    const first = validationDigest(JSON.parse(bytes.toString('utf8')));
    let nativeMessage = '';
    try { JSON.parse(invalid.toString('utf8')); } catch (error) {
        assert.ok(error instanceof SyntaxError);
        nativeMessage = error.message;
    }
    assert.ok(nativeMessage);
    for (let invocation = 0; invocation < 2; invocation++) {
        bytes.write('1', 9);
        let measurement: NextStepMeasurement | undefined;
        withNextStepMeasurement(() => withInvocationReadObservation(() => {
            assert.equal(readReviewValidationContentDigest(bytes), first);
            assert.equal(readReviewValidationContentDigest(Buffer.from(bytes)), first);
            bytes.write('2', 9);
            const second = validationDigest(JSON.parse(bytes.toString('utf8')));
            assert.notEqual(second, first);
            assert.equal(readReviewValidationContentDigest(bytes), second);
            assert.equal(readReviewValidationContentDigest(bytes), second);
            assert.throws(() => readReviewValidationContentDigest(invalid), { name: 'SyntaxError', message: nativeMessage });
        }), value => { measurement = value; });
        assert.equal(measurement!.work['derive:review_preflight_content_digest'], 3);
    }
});
