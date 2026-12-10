import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { classifyExpectedRedOutput } from '../../../../src/gates/full-suite/full-suite-validation-failure-evidence';

describe('expected-RED output classification', () => {
    it('refuses explicit build failures of cargo, dotnet and Kotlin/Gradle', () => {
        for (const output of [
            ['   Compiling app v0.1.0', 'error[E0425]: cannot find value `parse` in this scope', 'error: could not compile `app` (lib test) due to 1 previous error'],
            ['  Determining projects to restore...', 'Calc.Tests.cs(7,13): error CS0246: The type or namespace name \'Calc\' could not be found', 'Build FAILED.'],
            ['> Task :compileTestKotlin FAILED', 'e: CalcTest.kt: (5, 9): Unresolved reference: Calc', 'Compilation error. See log for more details']
        ]) assert.equal(classifyExpectedRedOutput(output), 'not-test-failure', output.join('\n'));
    });

    it('accepts a test that fails with SyntaxError or ImportError after the tests started', () => {
        assert.notEqual(classifyExpectedRedOutput([' RUN  v2.1.0 /repo', ' FAIL  src/parser.test.ts > parse > rejects a bad token',
            'SyntaxError: Unexpected token } in JSON at position 4', ' Test Files  1 failed (1)']), 'not-test-failure');
        assert.notEqual(classifyExpectedRedOutput(['  parser', '    ✓ reads a token', '    1) rejects a bad token', '  1 passing (5ms)',
            '  1 failing', '  1) parser', '       rejects a bad token:', '     ImportError: cannot import name parse']), 'not-test-failure');
    });

    it('still refuses SyntaxError and ImportError before any test ran', () => {
        assert.equal(classifyExpectedRedOutput([' FAIL  src/parser.test.ts [ src/parser.test.ts ]',
            'SyntaxError: Unexpected token \'}\'', ' Test Files  1 failed (1)']), 'not-test-failure');
        assert.equal(classifyExpectedRedOutput(['ImportError while importing test module tests/test_parser.py',
            'ERROR collecting tests/test_parser.py']), 'not-test-failure');
    });

    it('keeps unclassifiable opaque output for the test review', () => {
        assert.equal(classifyExpectedRedOutput(['checking specification case', 'case did not hold']), 'unrecognized');
    });
});
