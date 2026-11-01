import * as fs from 'node:fs';
import * as path from 'node:path';
import { runGit } from '../../cli/commands/gate-test-helpers';
import { COVERAGE_WALK_SCENARIOS } from './walk-coverage-scenarios';
import type { WalkScenario } from './navigator-walk';

const REVIEWS = 'garda-agent-orchestrator/runtime/reviews';
const CLEAN = {
    edits: [{ path: 'src/app.ts', append: '// evidence edge\n' }, { path: 'tests/app.test.ts', append: '// evidence edge\n' }],
    expectedReviews: { code: 1, test: 1 }, expectedModes: ['code:FULL', 'test:FULL']
};

export const EVIDENCE_EDGE_WALK_SCENARIOS: readonly WalkScenario[] = [
    {
        ...CLEAN, id: 'coverage-invalid-optional-selection',
        disturbanceReason: 'Corrupt selection_phase in native optional-skill selection after classification.',
        prepare: async (root, steps) => {
            const classifications = steps.filter(step => step.gate === 'classify-change');
            const last = steps.at(-1);
            if (last?.gate !== 'classify-change' || last.exitCode !== 0) return;
            if (classifications.length === 1) {
                const file = path.join(root, REVIEWS, 'T-WALK-optional-skill-selection.json');
                const selection = JSON.parse(fs.readFileSync(file, 'utf8'));
                selection.selection_phase = 'invalid-stand-phase';
                fs.writeFileSync(file, JSON.stringify(selection));
            } else if (classifications.length === 2 && !last.reason.includes('current optional-skill selection artifact is invalid')) {
                throw new Error('Invalid optional-skill selection did not select its native recovery route.');
            }
        }
    },
    ...(['deny', 'no-reset', 'protected-source'] as const).map(mode => ({
        ...CLEAN, id: 'coverage-operator-' + mode,
        expectedReviews: {}, expectedModes: [],
        expectedBlockedGate: mode === 'protected-source' ? 'enter-task-mode' : 'operator-maintenance',
        expectedGuidance: mode === 'deny' ? /operator/iu : mode === 'no-reset'
            ? /Audited task reset must be enabled/iu : /fresh operator approval is required/iu,
        disturbanceReason: 'Protected control-plane edit after entry requires explicit operator recovery.',
        configure: (root: string) => {
            const file = path.join(root, 'garda-agent-orchestrator/live/config/workflow-config.json');
            const config = JSON.parse(fs.readFileSync(file, 'utf8'));
            config.orchestrator_work_policy.mode = mode === 'deny' ? 'deny_agent_entry' : 'require_operator_confirmation';
            config.task_reset.enabled = false;
            fs.writeFileSync(file, JSON.stringify(config));
        },
        prepare: async (root: string, steps: Parameters<NonNullable<WalkScenario['prepare']>>[1]) => {
            const last = steps.at(-1);
            if (last?.gate !== 'load-rule-pack' || !last.command?.includes('POST_PREFLIGHT') || last.exitCode !== 0) return;
            const relative = 'garda-agent-orchestrator/' + (mode === 'protected-source'
                ? 'src/cli/operator-owned-probe.ts' : 'live/config/workflow-config.json');
            const file = path.join(root, relative);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.appendFileSync(file, '\n');
            if (mode === 'protected-source' && runGit(root, ['add', '--force', relative]).status !== 0) {
                throw new Error('Cannot stage the protected source disturbance in its disposable fixture.');
            }
        }
    } satisfies WalkScenario)),
    {
        ...COVERAGE_WALK_SCENARIOS.find(scenario => scenario.id === 'coverage-planned-scope')!,
        id: 'coverage-compile-plan-drift',
        edits: [...CLEAN.edits, { path: 'src/auth.ts', append: '// outside frozen plan\n' }],
        disturbanceReason: 'Introduce a production edit outside the original approved task plan.',
        expectedReviews: {}, expectedModes: [], expectedFailingGates: ['compile-gate'], expectedGates: [],
        expectedBlockedGate: 'compile-gate',
        expectedGuidance: /last compile rejected.*outside the approved task plan.*Otherwise revert/isu
    },
    {
        ...CLEAN, id: 'coverage-lost-receipts-after-completion',
        disturbanceReason: 'Lose canonical and immutable test receipts after the native completion gate.',
        expectedBlockedGate: 'task-audit-summary', expectedGuidance: /restart|reset|restore/iu,
        prepare: async (root, steps) => {
            if (steps.at(-1)?.gate !== 'completion-gate' || steps.at(-1)?.exitCode !== 0) return;
            const reviews = path.join(root, REVIEWS);
            const receipts = fs.readdirSync(reviews).filter(name => /^T-WALK-test.*receipt.*\.json$/u.test(name));
            if (!receipts.length) throw new Error('No native test receipts to remove after completion.');
            for (const name of receipts) fs.unlinkSync(path.join(reviews, name));
        }
    },
    ...(['handshake', 'shell-smoke'] as const).map((kind): WalkScenario => ({
        ...CLEAN, id: 'coverage-lost-startup-' + kind,
        disturbanceReason: 'Lose the native ' + kind + ' artifact after the startup sequence passed.',
        expectedFailingGates: ['classify-change'],
        expectedBlockedGate: 'classify-change', expectedGuidance: /Ask the operator.*reset the task \(garda gate task-reset\), then enter it again/u,
        expectedReviews: {}, expectedModes: [],
        prepare: async (root, steps) => {
            const last = steps.at(-1);
            if (last?.gate === 'shell-smoke-preflight' && last.exitCode === 0
                && steps.filter(step => step.gate === 'shell-smoke-preflight').length === 1) {
                fs.unlinkSync(path.join(root, REVIEWS, 'T-WALK-' + kind + '.json'));
            }
        }
    })),
    {
        ...CLEAN, id: 'coverage-lost-code-context-before-test',
        disturbanceReason: 'Lose the accepted code context before the downstream test review starts.',
        expectedReviews: { code: 2, test: 1 }, expectedModes: ['code:FULL', 'code:FULL', 'test:FULL'],
        expectedGates: ['restart-coherent-cycle'],
        prepare: async (root, steps) => {
            const last = steps.at(-1);
            if (last?.gate === 'record-review-result' && last.exitCode === 0
                && steps.filter(step => step.gate === 'record-review-result').length === 1) {
                fs.unlinkSync(path.join(root, REVIEWS, 'T-WALK-code-review-context.json'));
            }
        }
    }
];
