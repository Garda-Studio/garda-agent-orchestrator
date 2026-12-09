import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createWalkTemplate, walkTask } from '../../synthetic/engine/navigator-walk';
import { unresolvedCaseWithBlockingFindingScenario } from '../../synthetic/engine/walk-unresolved-case-field-scenario';

test('an UNRESOLVED terminal case with the reviewer\'s own blocking finding records as FAIL and goes to remediation (OnlineSample T-032 control)',
    { timeout: 1_800_000, concurrency: false }, async () => {
        const template = await createWalkTemplate(path.resolve('.'));
        try {
            const result = await walkTask(template, unresolvedCaseWithBlockingFindingScenario());
            // The scenario oracle runs inside the walk; its failure turns the outcome into an exception with the detail.
            assert.equal(result.outcome, 'done', result.detail);
        } finally {
            fs.rmSync(template, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        }
    });
