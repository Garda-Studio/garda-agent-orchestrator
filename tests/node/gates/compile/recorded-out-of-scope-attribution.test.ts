import test from 'node:test';
import assert from 'node:assert/strict';
import { displayableFailureReferences, fullSuiteFailureExecuted, recordedFailureAttributionText } from '../../../../src/gates/full-suite/recorded-out-of-scope-failures';

test('opaque legacy references and mixed lists are never displayed as confirmed failing tests', () => {
    for (const refs of [[], ['14:19:54.151'], ['java.lang.RuntimeException'], ['org.apache.maven.plugins'],
        ['tests/real.case', '14:19:54.151'], ['../tests/escaped.case'], ['/tests/absolute.case'], ['C:/tests/absolute.case'],
        ['tests/../escaped.case'], ['tests//ambiguous.case'], ['tests/line\nfeed.case'], ['tests/pipe|cell.case'],
        ['tests\\windows.case']]) {
        assert.equal(displayableFailureReferences(refs), null);
        assert.match(recordedFailureAttributionText(refs), /^Tests: not attributed/u);
        assert.doesNotMatch(recordedFailureAttributionText(refs), /Failing tests:|14:19|RuntimeException/u);
    }
});

test('relative references remain informational and technology independent without changing their bytes', () => {
    const refs = ['tests/widget.test.cjs', 'backend/src/test/java/Example.java', 'odd/custom suite.unknown'];
    const before = JSON.stringify(refs);
    assert.equal(displayableFailureReferences(refs), refs);
    assert.equal(recordedFailureAttributionText(refs), `Reported failure references (informational): ${refs.join(', ')}`);
    assert.equal(JSON.stringify(refs), before);
});

test('only a failure that observed a test process is an executed failure', () => {
    const output = 'garda-agent-orchestrator/runtime/reviews/T-1-full-suite-output.log';
    for (const details of [
        { exit_code: 1, timed_out: false, output_artifact_path: output },
        { exit_code: 1, timed_out: false, command_executed: undefined },
        { exit_code: null, timed_out: true, output_artifact_path: output },
        // An older post-run freshness rejection dropped the exit code but retained the run's output.
        { exit_code: null, timed_out: false, output_artifact_path: output },
        { exit_code: 0, timed_out: false, output_artifact_path: output }
    ]) assert.equal(fullSuiteFailureExecuted(details), true, JSON.stringify(details));
    for (const details of [
        { exit_code: null, timed_out: false, command_executed: false },
        { exit_code: 1, timed_out: false, output_artifact_path: output, command_executed: false },
        // Older pre-run refusals: no exit code, no timeout and no retained output.
        { exit_code: null, timed_out: false },
        { exit_code: null, timed_out: false, output_artifact_path: null },
        null, 'FAILED'
    ]) assert.equal(fullSuiteFailureExecuted(details), false, JSON.stringify(details));
});
