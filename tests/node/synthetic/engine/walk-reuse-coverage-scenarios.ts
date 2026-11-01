import * as fs from 'node:fs';
import * as path from 'node:path';
import { splitCommandLine } from '../../../../src/core/command-line';
import { COVERAGE_WALK_SCENARIOS } from './walk-coverage-scenarios';
import type { WalkScenario } from './navigator-walk';

const BUNDLE = 'garda-agent-orchestrator';
const EDITS = [{ path: 'src/app.ts', append: '// current-cycle reuse\n' }, { path: 'tests/app.test.ts', append: '// current-cycle reuse\n' }];

function repeatedCompile(lane: 'code' | 'test' | 'security', loseScoped = false): WalkScenario {
    let repeated = false;
    const lanes = lane === 'security' ? ['code', 'security', 'test'] : ['code', 'test'];
    return {
        id: 'coverage-repeat-compile-' + lane + (loseScoped ? '-lost-scoped' : ''),
        edits: EDITS, requiredLanes: lanes, fullSuitePlacement: 'before_completion',
        expectedReviews: Object.fromEntries(lanes.map(type => [type, 1])), expectedModes: lanes.map(type => type + ':FULL'),
        disturbanceReason: 'Repeat native compile after accepted ' + lane + ' review with unchanged source'
            + (loseScoped ? ', then lose the native security scoped metadata.' : '.'),
        prepare: async (root, steps, run) => {
            if (!steps.length) repeated = false;
            const last = steps.at(-1);
            if (repeated || last?.gate !== 'record-review-result' || last.exitCode !== 0
                || !last.command?.includes('--review-type "' + lane + '"')) return;
            const command = steps.find(step => step.gate === 'compile-gate' && step.exitCode === 0)?.command;
            if (!command) throw new Error('No successful native compile command to repeat.');
            const args = splitCommandLine(command);
            await run(args.slice(args.indexOf('gate') + 1));
            repeated = true;
            if (loseScoped) fs.unlinkSync(path.join(root, BUNDLE, 'runtime/reviews/T-WALK-security-scoped.json'));
        }
    };
}

function upstreamReuseAfterEvidenceLoss(loseScoped: boolean): WalkScenario {
    let injected = false;
    const lanes = ['refactor', 'code', 'security', 'test'];
    const order = ['refactor', 'code', 'db', 'security', 'api', 'performance', 'infra', 'dependency', 'test'];
    return {
        id: 'coverage-upstream-reuse-' + (loseScoped ? 'lost-scoped' : 'context'),
        edits: EDITS, requiredLanes: lanes, fullSuitePlacement: 'before_completion',
        dependencyGraph: { preparation_order: order,
            dependencies: Object.fromEntries(order.map(lane => [lane, lane === 'test' ? lanes.slice(0, -1) : []])) },
        expectedReviews: Object.fromEntries(lanes.map(lane => [lane, 1])), expectedModes: lanes.map(lane => lane + ':FULL'),
        disturbanceReason: 'Repeat native compile/reuse, then lose refactor context while an authenticated security reuse belongs to the preceding compile'
            + (loseScoped ? ', also losing its scoped metadata.' : '.'),
        expectedBlockedGate: loseScoped ? 'build-scoped-diff' : 'build-review-context',
        expectedGuidance: loseScoped ? /requires lane-domain-current 'security' PASS evidence to be rebound/u
            : /current-cycle 'security' binding before downstream 'refactor' review-context preparation/u,
        prepare: async (root, steps, run) => {
            if (!steps.length) injected = false;
            const last = steps.at(-1);
            if (injected || last?.gate !== 'record-review-result' || last.exitCode !== 0
                || !last.command?.includes('--review-type "test"')) return;
            injected = true;
            const repeat = async (gate: string, lane?: string): Promise<void> => {
                const command = steps.find(step => step.gate === gate && step.exitCode === 0
                    && (!lane || step.command?.includes('--review-type "' + lane + '"')))?.command;
                if (!command) throw new Error('No native command to repeat: ' + gate + ' ' + lane);
                const args = splitCommandLine(command);
                await run(args.slice(args.indexOf('gate') + 1));
            };
            await repeat('compile-gate');
            await repeat('build-review-context', 'code');
            await repeat('build-review-context', 'security');
            await repeat('compile-gate');
            await repeat('build-review-context', 'code');
            fs.unlinkSync(path.join(root, BUNDLE, 'runtime/reviews/T-WALK-refactor-review-context.json'));
            if (loseScoped) fs.unlinkSync(path.join(root, BUNDLE, 'runtime/reviews/T-WALK-security-scoped.json'));
        }
    };
}

export const REUSE_COVERAGE_WALK_SCENARIOS: readonly WalkScenario[] = [
    {
        ...COVERAGE_WALK_SCENARIOS.find(scenario => scenario.id === 'coverage-review-follow-ups')!,
        id: 'coverage-per-finding-follow-ups',
        configure: root => {
            const file = path.join(root, BUNDLE, 'live/config/profiles.json');
            const config = JSON.parse(fs.readFileSync(file, 'utf8'));
            config.built_in_profiles.balanced.review_follow_up_policy.materialization_mode = 'per_finding';
            fs.writeFileSync(file, JSON.stringify(config));
        }
    },
    repeatedCompile('code'), repeatedCompile('test'), repeatedCompile('security', true),
    upstreamReuseAfterEvidenceLoss(false), upstreamReuseAfterEvidenceLoss(true)
];
