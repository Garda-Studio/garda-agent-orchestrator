import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
    collectSourceInventory,
    runInit,
    USAGE_CONTRACT_MARKERS
} from '../../../src/materialization/init';
import { getProjectDiscovery } from '../../../src/materialization/project-discovery';
import {
    hasAnyActiveTask,
    MANAGED_CONFIG_NAMES,
    mergeProfilesConfigWithTemplate,
    runInitConfigStage
} from '../../../src/materialization/init/init-config-stage';
import {
    runInitReportingStage
} from '../../../src/materialization/init/init-reporting-stage';
import {
    runInitRuleStage
} from '../../../src/materialization/init/init-rule-stage';
import { copyDirectoryRecursive as copyInitDirectory } from '../../../src/materialization/init/init-filesystem';
import { RULE_FILES } from '../../../src/materialization/rule-materialization';
import { syncOptionalRuleSupportFiles } from '../../../src/materialization/rule-support-files';
import { buildDefaultReviewRemediationModePolicy } from '../../../src/policy/review-remediation-mode-policy';

function findRepoRoot(): string {
    let current = __dirname;
    while (current !== path.dirname(current)) {
        if (
            fs.existsSync(path.join(current, 'VERSION'))
            && fs.existsSync(path.join(current, 'template'))
        ) {
            return current;
        }
        current = path.dirname(current);
    }
    throw new Error('Cannot find repo root');
}

function copyDirectoryRecursive(source: string, destination: string): void {
    fs.mkdirSync(destination, { recursive: true });
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
        const sourcePath = path.join(source, entry.name);
        const destinationPath = path.join(destination, entry.name);
        if (entry.isDirectory()) {
            copyDirectoryRecursive(sourcePath, destinationPath);
        } else {
            fs.copyFileSync(sourcePath, destinationPath);
        }
    }
}

describe('init destination containment', () => {
    it('rejects a hard-linked destination before copying any support file', () => {
        const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gao-init-contained-'));
        try {
            const src = path.join(base, 'src');
            const root = path.join(base, 'root');
            const dst = path.join(root, 'live');
            fs.mkdirSync(src);
            fs.mkdirSync(dst, { recursive: true });
            fs.writeFileSync(path.join(src, 'safe.txt'), 'new-safe');
            fs.writeFileSync(path.join(src, 'linked.txt'), 'new-linked');
            const outside = path.join(base, 'outside.txt');
            fs.writeFileSync(outside, 'outside');
            fs.linkSync(outside, path.join(dst, 'linked.txt'));
            assert.throws(() => copyInitDirectory(src, dst, { destinationRoot: root }), /hard-linked/);
            assert.equal(fs.existsSync(path.join(dst, 'safe.txt')), false);
            assert.equal(fs.readFileSync(outside, 'utf8'), 'outside');
        } finally {
            fs.rmSync(base, { recursive: true, force: true });
        }
    });

    it('rejects a linked support directory before copying into it', (t) => {
        const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gao-init-junction-'));
        try {
            const src = path.join(base, 'src');
            const root = path.join(base, 'root');
            const outside = path.join(base, 'outside');
            fs.mkdirSync(src);
            fs.mkdirSync(root);
            fs.mkdirSync(outside);
            fs.writeFileSync(path.join(src, 'rule.md'), 'new-rule');
            const dst = path.join(root, 'live');
            try {
                fs.symlinkSync(outside, dst, process.platform === 'win32' ? 'junction' : 'dir');
            } catch (error: unknown) {
                const code = (error as NodeJS.ErrnoException).code;
                if (code === 'EPERM' || code === 'EACCES' || code === 'ENOTSUP') {
                    t.skip(`Link creation is unavailable: ${code}`);
                    return;
                }
                throw error;
            }
            assert.throws(() => copyInitDirectory(src, dst, { destinationRoot: root }), /symlink or junction/);
            assert.equal(fs.existsSync(path.join(outside, 'rule.md')), false);
        } finally {
            fs.rmSync(base, { recursive: true, force: true });
        }
    });
});

describe('profile config materialization migration', () => {
    it('backfills legacy built-in profiles and preserves omission for user profiles', () => {
        const currentPolicy = buildDefaultReviewRemediationModePolicy();
        const template = {
            version: 1,
            active_profile: 'balanced',
            built_in_profiles: {
                balanced: {
                    description: 'Balanced',
                    depth: 2,
                    review_remediation_mode_policy: currentPolicy
                }
            },
            user_profiles: {}
        };
        const legacy = structuredClone(template) as unknown as Record<string, unknown>;
        const legacyBuiltIns = legacy.built_in_profiles as Record<string, Record<string, unknown>>;
        legacyBuiltIns.BALANCED = legacyBuiltIns.balanced;
        delete legacyBuiltIns.balanced;
        delete legacyBuiltIns.BALANCED.review_remediation_mode_policy;
        legacy.user_profiles = { custom: { description: 'Custom', depth: 2 } };

        const migrated = mergeProfilesConfigWithTemplate(template, legacy, {
            allowedReviewTypeIds: ['architecture-boundary']
        });
        assert.deepEqual((migrated.built_in_profiles as Record<string, Record<string, unknown>>)
            .balanced.review_remediation_mode_policy, {
            ...currentPolicy, delta_eligible_review_types: ['architecture-boundary', ...currentPolicy.delta_eligible_review_types].sort()
        });
        assert.equal(Object.hasOwn((migrated.user_profiles as Record<string, object>).custom, 'review_remediation_mode_policy'), false);
        const fresh = mergeProfilesConfigWithTemplate(template, null);
        assert.equal(
            ((fresh.built_in_profiles as Record<string, Record<string, unknown>>)
                .balanced.review_remediation_mode_policy as Record<string, unknown>).policy_id,
            'conservative_review_remediation_mode_v1'
        );
    });

    it('migrates schema-1 lane defaults once and preserves schema-2 per-lane disables', () => {
        const currentPolicy = buildDefaultReviewRemediationModePolicy();
        const template = {
            version: 1,
            active_profile: 'balanced',
            built_in_profiles: {
                balanced: {
                    description: 'Balanced',
                    depth: 2,
                    review_remediation_mode_policy: currentPolicy
                }
            },
            user_profiles: {}
        };
        const legacyPolicy = {
            ...currentPolicy,
            schema_version: 1,
            delta_eligible_review_types: ['code']
        };
        const legacy = structuredClone(template) as unknown as Record<string, unknown>;
        (legacy.built_in_profiles as Record<string, Record<string, unknown>>)
            .balanced.review_remediation_mode_policy = legacyPolicy;
        legacy.USER_PROFILES = {
            custom: {
                description: 'Custom',
                depth: 2,
                review_remediation_mode_policy: structuredClone(legacyPolicy)
            }
        };
        delete legacy.user_profiles;

        const migrated = mergeProfilesConfigWithTemplate(template, legacy, {
            allowedReviewTypeIds: ['architecture-boundary']
        });
        const migratedPolicy = (migrated.built_in_profiles as Record<string, Record<string, unknown>>)
            .balanced.review_remediation_mode_policy as Record<string, unknown>;
        assert.equal(migratedPolicy.schema_version, 2);
        assert.deepEqual(migratedPolicy.delta_eligible_review_types, [
            'api',
            'architecture-boundary',
            'code',
            'db',
            'dependency',
            'infra',
            'performance',
            'security'
        ]);
        const migratedCustomPolicy = (migrated.user_profiles as Record<string, Record<string, unknown>>)
            .custom.review_remediation_mode_policy as Record<string, unknown>;
        assert.equal(migratedCustomPolicy.schema_version, 2);
        assert.deepEqual(
            migratedCustomPolicy.delta_eligible_review_types,
            migratedPolicy.delta_eligible_review_types
        );

        const configured = structuredClone(template) as unknown as Record<string, unknown>;
        const configuredPolicy = (configured.built_in_profiles as Record<string, Record<string, unknown>>)
            .balanced.review_remediation_mode_policy as Record<string, unknown>;
        configuredPolicy.delta_eligible_review_types = [];
        const preserved = mergeProfilesConfigWithTemplate(template, configured, {
            allowedReviewTypeIds: ['architecture-boundary']
        });
        assert.deepEqual(
            ((preserved.built_in_profiles as Record<string, Record<string, unknown>>)
                .balanced.review_remediation_mode_policy as Record<string, unknown>).delta_eligible_review_types,
            []
        );
    });
});

function createStageWorkspace(repoRoot: string): {
    projectRoot: string;
    bundleRoot: string;
    templateRoot: string;
    liveRoot: string;
} {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gao-init-stage-'));
    const bundleRoot = path.join(projectRoot, 'garda-agent-orchestrator');
    const templateRoot = path.join(bundleRoot, 'template');
    const liveRoot = path.join(bundleRoot, 'live');
    copyDirectoryRecursive(path.join(repoRoot, 'template'), templateRoot);
    fs.copyFileSync(path.join(repoRoot, 'VERSION'), path.join(bundleRoot, 'VERSION'));
    fs.mkdirSync(path.join(bundleRoot, 'runtime'), { recursive: true });
    fs.mkdirSync(path.join(liveRoot, 'docs', 'agent-rules'), { recursive: true });
    return { projectRoot, bundleRoot, templateRoot, liveRoot };
}

describe('init materialization stages', () => {
    it('rejects a linked optional-rule destination directory', (t) => {
        const workspace = createStageWorkspace(repoRoot);
        try {
            const outside = path.join(workspace.projectRoot, 'outside-rules');
            fs.mkdirSync(outside);
            const liveDocs = path.join(workspace.liveRoot, 'docs');
            fs.mkdirSync(liveDocs, { recursive: true });
            fs.rmdirSync(path.join(liveDocs, 'agent-rules'));
            try {
                fs.symlinkSync(outside, path.join(liveDocs, 'agent-rules'), 'junction');
            } catch (error: unknown) {
                const code = (error as NodeJS.ErrnoException).code;
                if (['EPERM', 'EACCES', 'ENOTSUP'].includes(code || '')) {
                    t.skip(`Junctions unavailable: ${code}`);
                    return;
                }
                throw error;
            }
            assert.throws(() => syncOptionalRuleSupportFiles({ bundleRoot: workspace.bundleRoot }), /symlink|junction/);
            assert.deepEqual(fs.readdirSync(outside), []);
        } finally {
            fs.rmSync(workspace.projectRoot, { recursive: true, force: true });
        }
    });

    const repoRoot = findRepoRoot();

    it('collects deterministic source-inventory entries through the filesystem contract', () => {
        const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gao-init-inventory-'));
        try {
            fs.mkdirSync(path.join(projectRoot, 'docs', 'agent-rules'), { recursive: true });
            fs.mkdirSync(path.join(projectRoot, 'docs', 'nested'), { recursive: true });
            fs.writeFileSync(path.join(projectRoot, 'AGENTS.md'), '# Agents\n', 'utf8');
            fs.writeFileSync(
                path.join(projectRoot, 'docs', 'agent-rules', '10-project-context.md'),
                '# Context\n',
                'utf8'
            );
            fs.writeFileSync(
                path.join(projectRoot, 'docs', 'agent-rules', '00-core.md'),
                '# Core\n',
                'utf8'
            );
            fs.writeFileSync(
                path.join(projectRoot, 'docs', 'nested', 'guide.md'),
                '# Guide\n',
                'utf8'
            );
            fs.writeFileSync(
                path.join(projectRoot, 'docs', 'nested', 'ignored.txt'),
                'not markdown\n',
                'utf8'
            );

            const inventory = collectSourceInventory(projectRoot);
            const agentsEntrypoint = inventory.legacyEntrypoints.find(
                (entry) => entry.path === 'AGENTS.md'
            );

            assert.equal(inventory.projectRoot, projectRoot.replace(/\\/g, '/'));
            assert.deepEqual(inventory.legacyRuleFiles, [
                'docs/agent-rules/00-core.md',
                'docs/agent-rules/10-project-context.md'
            ]);
            assert.deepEqual(inventory.docsMarkdownFiles, [
                'docs/agent-rules/00-core.md',
                'docs/agent-rules/10-project-context.md',
                'docs/nested/guide.md'
            ]);
            assert.equal(agentsEntrypoint?.exists, true);
            assert.equal(inventory.docsMarkdownFiles.includes('docs/nested/ignored.txt'), false);
        } finally {
            fs.rmSync(projectRoot, { recursive: true, force: true });
        }
    });

    it('preserves project discovery snapshots byte-for-byte in existing mixed rules on update', () => {
        const workspace = createStageWorkspace(repoRoot);
        try {
            const options = {
                targetRoot: workspace.projectRoot,
                bundleRoot: workspace.bundleRoot,
                templateRoot: workspace.templateRoot,
                liveRoot: workspace.liveRoot,
                templateRuleRoot: path.join(workspace.templateRoot, 'docs', 'agent-rules'),
                liveRuleRoot: path.join(workspace.liveRoot, 'docs', 'agent-rules'),
                workflowConfigPath: path.join(workspace.liveRoot, 'config', 'workflow-config.json'),
                dryRun: false,
                timestampIso: '2026-07-26T00:00:00.000Z',
                lang: 'English',
                brevity: 'concise',
                discovery: getProjectDiscovery(workspace.projectRoot),
                preservedCompileGateCommand: null
            };
            runInitRuleStage(options);
            const commandsPath = path.join(workspace.liveRoot, 'docs', 'agent-rules', '40-commands.md');
            const live = fs.readFileSync(commandsPath, 'utf8').replace(/\n## Project Discovery Snapshot[\s\S]*$/u, '');
            fs.writeFileSync(commandsPath, [
                live, '## Project Discovery Snapshot', '- Files considered: 515',
                '- Detected stacks: Node.js or JavaScript, TypeScript', '',
                '## Project Discovery Snapshot', '- Files considered: 3', '',
                '### Manual Validation Evidence Selector', 'Keep this user-visible rule.', ''
            ].join('\n'), 'utf8');

            const before = fs.readFileSync(commandsPath);
            runInitRuleStage(options);

            const refreshed = fs.readFileSync(commandsPath, 'utf8');
            const snapshotStart = Buffer.from('## Project Discovery Snapshot');
            const after = fs.readFileSync(commandsPath);
            assert.deepEqual(after.subarray(after.indexOf(snapshotStart)), before.subarray(before.indexOf(snapshotStart)));
            assert.equal(refreshed.match(/^## Project Discovery Snapshot/gmu)?.length, 2);
            assert.ok(refreshed.includes('Files considered: 515'));
            assert.ok(refreshed.includes('### Manual Validation Evidence Selector'));
            assert.ok(refreshed.includes('Keep this user-visible rule.'));
        } finally {
            fs.rmSync(workspace.projectRoot, { recursive: true, force: true });
        }
    });

    it('materializes rule and project-memory outputs through the rule-stage contract', () => {
        const workspace = createStageWorkspace(repoRoot);
        try {
            const result = runInitRuleStage({
                targetRoot: workspace.projectRoot,
                bundleRoot: workspace.bundleRoot,
                templateRoot: workspace.templateRoot,
                liveRoot: workspace.liveRoot,
                templateRuleRoot: path.join(workspace.templateRoot, 'docs', 'agent-rules'),
                liveRuleRoot: path.join(workspace.liveRoot, 'docs', 'agent-rules'),
                workflowConfigPath: path.join(workspace.liveRoot, 'config', 'workflow-config.json'),
                dryRun: false,
                timestampIso: '2026-07-26T00:00:00.000Z',
                lang: 'English',
                brevity: 'concise',
                discovery: getProjectDiscovery(workspace.projectRoot),
                preservedCompileGateCommand: null
            });

            assert.equal(result.ruleSourceMap.length, RULE_FILES.length);
            assert.equal(result.copiedSupportDirs, 5);
            assert.equal(result.seededDirs, 1);
            assert.ok(fs.existsSync(path.join(
                workspace.liveRoot,
                'docs',
                'agent-rules',
                '00-core.md'
            )));
            assert.ok(fs.existsSync(path.join(
                workspace.liveRoot,
                'docs',
                'agent-rules',
                '15-project-memory.md'
            )));
            assert.ok(fs.existsSync(result.projectMemoryBootstrapReport.path));
        } finally {
            fs.rmSync(workspace.projectRoot, { recursive: true, force: true });
        }
    });

    it('preserves existing workflow values and applies runtime overrides through the config-stage contract', () => {
        const workspace = createStageWorkspace(repoRoot);
        try {
            const liveConfigRoot = path.join(workspace.liveRoot, 'config');
            fs.mkdirSync(liveConfigRoot, { recursive: true });
            const templateWorkflowConfig = JSON.parse(fs.readFileSync(
                path.join(workspace.templateRoot, 'config', 'workflow-config.json'),
                'utf8'
            )) as Record<string, unknown>;
            const existingWorkflowConfig = {
                ...templateWorkflowConfig,
                custom_stage_fixture: 'preserve-me',
                full_suite_validation: {
                    ...(templateWorkflowConfig.full_suite_validation as Record<string, unknown>),
                    enabled: false
                }
            };
            const workflowConfigPath = path.join(liveConfigRoot, 'workflow-config.json');
            fs.writeFileSync(
                workflowConfigPath,
                JSON.stringify(existingWorkflowConfig, null, 2),
                'utf8'
            );

            const result = runInitConfigStage({
                targetRoot: workspace.projectRoot,
                templateRoot: workspace.templateRoot,
                liveRoot: workspace.liveRoot,
                workflowConfigExistedBeforeRun: true,
                preserveLegacyWorkflowConfigOmission: false,
                discovery: getProjectDiscovery(workspace.projectRoot),
                preservedCompileGateCommand: null,
                tokenEconomyEnabled: false,
                dryRun: false
            });

            const materializedWorkflowConfig = JSON.parse(fs.readFileSync(
                workflowConfigPath,
                'utf8'
            )) as Record<string, unknown>;
            const tokenEconomyConfig = JSON.parse(fs.readFileSync(
                path.join(liveConfigRoot, 'token-economy.json'),
                'utf8'
            )) as Record<string, unknown>;
            assert.equal(materializedWorkflowConfig.custom_stage_fixture, 'preserve-me');
            assert.equal(
                (materializedWorkflowConfig.full_suite_validation as Record<string, unknown>).enabled,
                false
            );
            assert.equal(tokenEconomyConfig.enabled, false);
            assert.match(
                result.configMergeStatuses['workflow-config'],
                /^existing_values_preserved_and_missing_keys_filled /
            );
        } finally {
            fs.rmSync(workspace.projectRoot, { recursive: true, force: true });
        }
    });

    for (const name of MANAGED_CONFIG_NAMES) {
        it(`preserves malformed existing ${name} and rejects before other config writes`, () => {
            const workspace = createStageWorkspace(repoRoot);
            try {
                const liveConfigRoot = path.join(workspace.liveRoot, 'config');
                fs.mkdirSync(liveConfigRoot, { recursive: true });
                const configPath = path.join(liveConfigRoot, `${name}.json`);
                const original = '{ "private_fixture": "retained-marker"';
                fs.writeFileSync(configPath, original);
                const before = fs.readdirSync(liveConfigRoot).sort();
                assert.throws(() => runInitConfigStage({
                    targetRoot: workspace.projectRoot,
                    templateRoot: workspace.templateRoot,
                    liveRoot: workspace.liveRoot,
                    workflowConfigExistedBeforeRun: name === 'workflow-config',
                    preserveLegacyWorkflowConfigOmission: false,
                    discovery: getProjectDiscovery(workspace.projectRoot),
                    preservedCompileGateCommand: null,
                    tokenEconomyEnabled: true,
                    dryRun: false
                }), (error: unknown) => {
                    assert.ok(error instanceof Error);
                    assert.match(error.message, /existing.*config|config.*existing/i);
                    assert.equal(error.message.includes('retained-marker'), false);
                    return true;
                });
                assert.equal(fs.readFileSync(configPath, 'utf8'), original);
                assert.deepEqual(fs.readdirSync(liveConfigRoot).sort(), before);
            } finally {
                fs.rmSync(workspace.projectRoot, { recursive: true, force: true });
            }
        });
    }

    it('rejects invalid existing workflow config even when startup flags describe it as absent', () => {
        const workspace = createStageWorkspace(repoRoot);
        try {
            const configPath = path.join(workspace.liveRoot, 'config', 'workflow-config.json');
            fs.mkdirSync(path.dirname(configPath), { recursive: true });
            fs.writeFileSync(configPath, 'null');
            for (const preserveLegacyWorkflowConfigOmission of [false, true]) {
                assert.throws(() => runInitConfigStage({
                    targetRoot: workspace.projectRoot,
                    templateRoot: workspace.templateRoot,
                    liveRoot: workspace.liveRoot,
                    workflowConfigExistedBeforeRun: false,
                    preserveLegacyWorkflowConfigOmission,
                    discovery: getProjectDiscovery(workspace.projectRoot),
                    preservedCompileGateCommand: null,
                    tokenEconomyEnabled: true,
                    dryRun: false
                }), /existing.*config|config.*existing/i);
                assert.equal(fs.readFileSync(configPath, 'utf8'), 'null');
            }
        } finally {
            fs.rmSync(workspace.projectRoot, { recursive: true, force: true });
        }
    });

    it('rejects a hard-linked live config without changing its outside alias', () => {
        const workspace = createStageWorkspace(repoRoot);
        try {
            const liveConfigRoot = path.join(workspace.liveRoot, 'config');
            fs.mkdirSync(liveConfigRoot, { recursive: true });
            const outside = path.join(workspace.projectRoot, 'outside-config.json');
            const original = fs.readFileSync(path.join(workspace.templateRoot, 'config', 'workflow-config.json'));
            fs.writeFileSync(outside, original);
            fs.linkSync(outside, path.join(liveConfigRoot, 'workflow-config.json'));
            assert.throws(() => runInitConfigStage({
                targetRoot: workspace.projectRoot,
                templateRoot: workspace.templateRoot,
                liveRoot: workspace.liveRoot,
                workflowConfigExistedBeforeRun: true,
                preserveLegacyWorkflowConfigOmission: false,
                discovery: getProjectDiscovery(workspace.projectRoot),
                preservedCompileGateCommand: null,
                tokenEconomyEnabled: false,
                dryRun: false
            }), /hard-linked/);
            assert.deepEqual(fs.readFileSync(outside), original);
        } finally {
            fs.rmSync(workspace.projectRoot, { recursive: true, force: true });
        }
    });

    it('rejects unreadable existing profiles before writing any other config', (t) => {
        const workspace = createStageWorkspace(repoRoot);
        const configRoot = path.join(workspace.liveRoot, 'config');
        const configPath = path.join(configRoot, 'profiles.json');
        const original = '{"retained":true}';
        fs.mkdirSync(configRoot, { recursive: true });
        fs.writeFileSync(configPath, original);
        const mutableFs = require('node:fs') as typeof fs;
        const originalRead = mutableFs.readFileSync;
        const readMock = t.mock.method(mutableFs, 'readFileSync', (...args: unknown[]) => {
            if (String(args[0]) === configPath) {
                throw Object.assign(new Error('fixture read denied'), { code: 'EACCES' });
            }
            return Reflect.apply(originalRead, mutableFs, args);
        });
        try {
            assert.throws(() => runInitConfigStage({
                targetRoot: workspace.projectRoot,
                templateRoot: workspace.templateRoot,
                liveRoot: workspace.liveRoot,
                workflowConfigExistedBeforeRun: false,
                preserveLegacyWorkflowConfigOmission: false,
                discovery: getProjectDiscovery(workspace.projectRoot),
                preservedCompileGateCommand: null,
                tokenEconomyEnabled: true,
                dryRun: false
            }), /existing profiles configuration/i);
            assert.deepEqual(fs.readdirSync(configRoot), ['profiles.json']);
            readMock.mock.restore();
            assert.equal(fs.readFileSync(configPath, 'utf8'), original);
        } finally {
            readMock.mock.restore();
            fs.rmSync(workspace.projectRoot, { recursive: true, force: true });
        }
    });

    it('rejects a non-object existing profiles input during dry-run and preserves it', () => {
        const workspace = createStageWorkspace(repoRoot);
        const configRoot = path.join(workspace.liveRoot, 'config');
        const configPath = path.join(configRoot, 'profiles.json');
        try {
            fs.mkdirSync(configRoot, { recursive: true });
            fs.writeFileSync(configPath, '[]');
            assert.throws(() => runInitConfigStage({
                targetRoot: workspace.projectRoot,
                templateRoot: workspace.templateRoot,
                liveRoot: workspace.liveRoot,
                workflowConfigExistedBeforeRun: false,
                preserveLegacyWorkflowConfigOmission: false,
                discovery: getProjectDiscovery(workspace.projectRoot),
                preservedCompileGateCommand: null,
                tokenEconomyEnabled: true,
                dryRun: true
            }), /existing profiles configuration/i);
            assert.equal(fs.readFileSync(configPath, 'utf8'), '[]');
            assert.deepEqual(fs.readdirSync(configRoot), ['profiles.json']);
        } finally {
            fs.rmSync(workspace.projectRoot, { recursive: true, force: true });
        }
    });

    it('materializes reports and control-plane outputs through the reporting-stage contract', () => {
        const workspace = createStageWorkspace(repoRoot);
        try {
            const discovery = getProjectDiscovery(workspace.projectRoot);
            const timestampIso = '2026-07-26T00:00:00.000Z';
            const ruleStage = runInitRuleStage({
                targetRoot: workspace.projectRoot,
                bundleRoot: workspace.bundleRoot,
                templateRoot: workspace.templateRoot,
                liveRoot: workspace.liveRoot,
                templateRuleRoot: path.join(workspace.templateRoot, 'docs', 'agent-rules'),
                liveRuleRoot: path.join(workspace.liveRoot, 'docs', 'agent-rules'),
                workflowConfigPath: path.join(workspace.liveRoot, 'config', 'workflow-config.json'),
                dryRun: false,
                timestampIso,
                lang: 'English',
                brevity: 'concise',
                discovery,
                preservedCompileGateCommand: null
            });
            const configStage = runInitConfigStage({
                targetRoot: workspace.projectRoot,
                templateRoot: workspace.templateRoot,
                liveRoot: workspace.liveRoot,
                workflowConfigExistedBeforeRun: false,
                preserveLegacyWorkflowConfigOmission: false,
                discovery,
                preservedCompileGateCommand: null,
                tokenEconomyEnabled: true,
                dryRun: false
            });

            const result = runInitReportingStage({
                targetRoot: workspace.projectRoot,
                normalizedTarget: path.resolve(workspace.projectRoot),
                bundleRoot: workspace.bundleRoot,
                liveRoot: workspace.liveRoot,
                dryRun: false,
                timestampIso,
                projectName: path.basename(workspace.projectRoot),
                resolvedActiveEntryFiles: ['AGENTS.md'],
                providerOrchestratorProfiles: [],
                claudeOrchestratorFullAccess: false,
                providerMinimalism: true,
                ruleSourceMap: ruleStage.ruleSourceMap,
                copiedSupportDirs: ruleStage.copiedSupportDirs,
                configMergeStatuses: configStage.configMergeStatuses,
                lang: 'English',
                brevity: 'concise',
                trimmedSoT: 'Codex',
                canonicalEntrypoint: 'AGENTS.md',
                enforceNoAutoCommit: false,
                tokenEconomyEnabled: true,
                discovery,
                projectMemoryBootstrapReport: ruleStage.projectMemoryBootstrapReport.report,
                projectMemoryMaintenanceSummaryLine: configStage.projectMemoryMaintenanceSummaryLine,
                optionalQualityChecksNotice: configStage.optionalQualityChecksNotice,
                legacyStyleGuidanceActive: ruleStage.legacyStyleGuidanceActive,
                migrationResult: ruleStage.migrationResult,
                materializedWorkflowConfig: configStage.materializedWorkflowConfig
            });

            assert.ok(fs.existsSync(result.sourceInventoryPath));
            assert.ok(fs.existsSync(result.initReportPath));
            assert.ok(fs.existsSync(result.projectDiscoveryPath));
            assert.ok(fs.existsSync(result.skillsIndexPath));
            assert.match(
                fs.readFileSync(result.usagePath, 'utf8'),
                new RegExp(USAGE_CONTRACT_MARKERS.executeTasks)
            );
            assert.ok(fs.readFileSync(
                path.join(workspace.projectRoot, '.agentignore'),
                'utf8'
            ).includes('garda-agent-orchestrator/runtime/'));
        } finally {
            fs.rmSync(workspace.projectRoot, { recursive: true, force: true });
        }
    });

    it('assembles stage outputs through the runInit coordinator contract', () => {
        const workspace = createStageWorkspace(repoRoot);
        try {
            const result = runInit({
                targetRoot: workspace.projectRoot,
                bundleRoot: workspace.bundleRoot,
                assistantLanguage: 'English',
                assistantBrevity: 'concise',
                sourceOfTruth: 'Codex',
                tokenEconomyEnabled: false
            });

            assert.equal(result.targetRoot, path.resolve(workspace.projectRoot));
            assert.equal(result.ruleFilesMaterialized, RULE_FILES.length);
            assert.equal(result.ruleSourceMap.length, RULE_FILES.length);
            assert.equal(result.tokenEconomyEnabled, false);
            assert.match(
                result.workflowConfigMergeStatus,
                /^live_config_missing_template_applied /
            );
            assert.ok(fs.existsSync(result.initReportPath));
            assert.ok(fs.existsSync(result.projectMemoryBootstrapReportPath));
            assert.ok(fs.existsSync(result.usagePath));
        } finally {
            fs.rmSync(workspace.projectRoot, { recursive: true, force: true });
        }
    });

    it('migrates paths and review capabilities after a terminal queue row closes a readable active timeline', (t) => {
        const { projectRoot, bundleRoot, liveRoot, templateRoot } = createStageWorkspace(repoRoot);
        t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
        const init = () => runInit({ targetRoot: projectRoot, bundleRoot, sourceOfTruth: 'Codex' });
        init();
        const paths = path.join(liveRoot, 'config', 'paths.json');
        const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
        const legacyRuntimeRoots = ['src/', 'app/', 'apps/', 'backend/', 'frontend/', 'web/', 'api/', 'services/', 'packages/'];
        fs.writeFileSync(paths, JSON.stringify({ ...readJson(paths), runtime_roots: legacyRuntimeRoots }));
        const apiSkill = path.join(liveRoot, 'skills', 'api-contract-review');
        fs.mkdirSync(apiSkill, { recursive: true });
        fs.writeFileSync(path.join(apiSkill, 'SKILL.md'), '# API contract review\n');
        const capabilities = path.join(liveRoot, 'config', 'review-capabilities.json');
        assert.equal(readJson(capabilities).api, false);

        const queue = path.join(projectRoot, 'TASK.md');
        const writeQueue = (status: string) => fs.writeFileSync(queue, [
            '## Active Queue', '',
            '| ID | Status | Priority | Area | Title | Assignee | Updated | Profile | Notes |',
            '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
            `| T-014 | ${status} | P1 | test | Example | operator | 2026-11-26 | balanced | |\n`
        ].join('\n'));
        writeQueue('🟨 IN_PROGRESS');
        const events = path.join(bundleRoot, 'runtime', 'task-events');
        fs.mkdirSync(events, { recursive: true });
        const timeline = path.join(events, 'T-014.jsonl');
        fs.writeFileSync(timeline, '{"event_type":"STATUS_CHANGED","details":{"new_status":"IN_PROGRESS"}}\n');
        assert.equal(hasAnyActiveTask(projectRoot, bundleRoot), true);

        writeQueue('🟩 DONE');
        init();
        assert.deepEqual(readJson(paths).runtime_roots, readJson(path.join(templateRoot, 'config', 'paths.json')).runtime_roots);
        assert.equal(readJson(capabilities).api, true);

        fs.appendFileSync(queue, '| T-014 | DONE | P1 | test | Duplicate | operator | 2026-11-26 | balanced | |\n');
        assert.equal(hasAnyActiveTask(projectRoot, bundleRoot), true);

        writeQueue('🟩 DONE');
        fs.unlinkSync(timeline);
        fs.rmdirSync(events);
        fs.writeFileSync(events, 'Runtime task events cannot be discovered here.\n');
        assert.equal(hasAnyActiveTask(projectRoot, bundleRoot), true);
    });

    it('preserves the workspace through the runInit dry-run contract', () => {
        const workspace = createStageWorkspace(repoRoot);
        try {
            const result = runInit({
                targetRoot: workspace.projectRoot,
                bundleRoot: workspace.bundleRoot,
                assistantLanguage: 'English',
                assistantBrevity: 'concise',
                sourceOfTruth: 'Codex',
                dryRun: true,
                lifecycleLockAlreadyHeld: true
            });
            const materializedPaths = [
                path.join(workspace.projectRoot, 'AGENTS.md'),
                path.join(workspace.projectRoot, '.agentignore'),
                path.join(workspace.liveRoot, 'config'),
                path.join(workspace.liveRoot, 'docs', 'agent-rules', '00-core.md'),
                result.sourceInventoryPath,
                result.initReportPath,
                result.projectDiscoveryPath,
                result.skillsIndexPath,
                result.usagePath,
                result.projectMemoryBootstrapReportPath
            ];

            assert.equal(result.targetRoot, path.resolve(workspace.projectRoot));
            assert.ok(materializedPaths.every((candidatePath) => !fs.existsSync(candidatePath)));
        } finally {
            fs.rmSync(workspace.projectRoot, { recursive: true, force: true });
        }
    });
});
