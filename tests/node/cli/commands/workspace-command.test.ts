import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { handleInit } from '../../../../src/cli/commands/workspace-command';
import { handleReinit } from '../../../../src/cli/commands/workspace/workspace-maintenance-command';
import type { PromptSingleSelectConfig } from '../../../../src/cli/commands/cli-helpers';

function findRepoRoot(startDir: string): string {
    let current = path.resolve(startDir);
    while (current !== path.dirname(current)) {
        if (fs.existsSync(path.join(current, 'VERSION')) && fs.existsSync(path.join(current, 'template'))) {
            return current;
        }
        current = path.dirname(current);
    }
    throw new Error(`Cannot find repo root from ${startDir}`);
}

function copyDirRecursive(src: string, dst: string): void {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const srcPath = path.join(src, entry.name);
        const dstPath = path.join(dst, entry.name);
        if (entry.isDirectory()) {
            copyDirRecursive(srcPath, dstPath);
        } else {
            fs.copyFileSync(srcPath, dstPath);
        }
    }
}

function setupWorkspace(repoRoot: string) {
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gao-workspace-init-'));
    const bundleRoot = path.join(projectRoot, 'garda-agent-orchestrator');
    fs.mkdirSync(bundleRoot, { recursive: true });
    fs.copyFileSync(path.join(repoRoot, 'VERSION'), path.join(bundleRoot, 'VERSION'));
    copyDirRecursive(path.join(repoRoot, 'template'), path.join(bundleRoot, 'template'));
    fs.mkdirSync(path.join(bundleRoot, 'runtime'), { recursive: true });
    fs.mkdirSync(path.join(bundleRoot, 'live'), { recursive: true });
    return { projectRoot, bundleRoot };
}

test('handleInit forwards init-answer gitignore options into standalone init materialization', () => {
    const repoRoot = findRepoRoot(__dirname);
    const { projectRoot, bundleRoot } = setupWorkspace(repoRoot);
    const answersPath = path.join(bundleRoot, 'runtime', 'init-answers.json');
    fs.writeFileSync(answersPath, JSON.stringify({
        AssistantLanguage: 'English',
        AssistantBrevity: 'concise',
        SourceOfTruth: 'Claude',
        EnforceNoAutoCommit: 'false',
        ClaudeOrchestratorFullAccess: 'true',
        TokenEconomyEnabled: 'true',
        ProviderMinimalism: 'true',
        CollectedVia: 'CLI_NONINTERACTIVE',
        ActiveAgentFiles: 'CLAUDE.md, AGENTS.md'
    }, null, 2), 'utf8');

    const originalConsoleLog = console.log;
    console.log = () => undefined;
    try {
        handleInit(['--target-root', projectRoot], { name: 'garda-agent-orchestrator', version: '1.0.0' });
        const gitignore = fs.readFileSync(path.join(projectRoot, '.gitignore'), 'utf8');
        assert.ok(!gitignore.includes('.review-temp/'));
        const gitignoreEntries = gitignore.split(/\r?\n/);
        assert.ok(gitignoreEntries.includes('.claude/settings.local.json'));
        assert.ok(!gitignoreEntries.includes('.claude/'));
        assert.ok(!gitignoreEntries.includes('.claude/settings.json'));
        assert.ok(gitignore.includes('AGENTS.md'));
        assert.ok(!gitignore.includes('GEMINI.md'));
    } finally {
        console.log = originalConsoleLog;
        fs.rmSync(projectRoot, { recursive: true, force: true });
    }
});

test('interactive reinit prompts for saved Claude agent files and keeps the token-economy answer', async (context) => {
    const { projectRoot, bundleRoot } = setupWorkspace(findRepoRoot(__dirname));
    context.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
    const answersPath = path.join(bundleRoot, 'runtime', 'init-answers.json');
    fs.writeFileSync(answersPath, JSON.stringify({
        AssistantLanguage: 'English',
        AssistantBrevity: 'concise',
        SourceOfTruth: 'Codex',
        EnforceNoAutoCommit: 'false',
        ClaudeOrchestratorFullAccess: 'true',
        TokenEconomyEnabled: 'false',
        ProviderMinimalism: 'true',
        CollectedVia: 'CLI_NONINTERACTIVE',
        ActiveAgentFiles: 'AGENTS.md, CLAUDE.md'
    }));
    const cliHelpers = require('../../../../src/cli/commands/cli-helpers');
    const questions: string[] = [];
    context.mock.method(console, 'log', () => undefined);
    context.mock.method(cliHelpers, 'supportsInteractivePrompts', () => true);
    context.mock.method(cliHelpers, 'promptTextInput', async (_title: string, defaultValue: string) => defaultValue);
    context.mock.method(cliHelpers, 'promptSingleSelect', async (prompt: PromptSingleSelectConfig) => {
        questions.push(prompt.title);
        return prompt.defaultValue;
    });

    const packageJson = { name: 'garda-agent-orchestrator', version: '1.4.4' };
    handleInit(['--target-root', projectRoot], packageJson);
    await handleReinit(['--target-root', projectRoot, '--skip-verify', '--skip-manifest-validation'], packageJson);

    assert.deepEqual(questions, [
        'Set default response brevity',
        'Set primary source-of-truth entrypoint',
        'Set no-auto-commit guard mode',
        'Allow Claude Code to run Garda, git diff/log and grep without asking each time?',
        'Set provider entrypoint minimalism mode'
    ]);
    const savedAnswers = JSON.parse(fs.readFileSync(answersPath, 'utf8'));
    assert.equal(savedAnswers.ClaudeOrchestratorFullAccess, 'true');
    assert.equal(savedAnswers.TokenEconomyEnabled, 'false');
    const tokenConfig = JSON.parse(fs.readFileSync(path.join(bundleRoot, 'live', 'config', 'token-economy.json'), 'utf8'));
    assert.equal(tokenConfig.enabled, false);
});

test('handleInit materializes strict_sequential review_execution_policy when bundle exists but live version does not', () => {
    const repoRoot = findRepoRoot(__dirname);
    const { projectRoot, bundleRoot } = setupWorkspace(repoRoot);
    const answersPath = path.join(bundleRoot, 'runtime', 'init-answers.json');
    const workflowConfigPath = path.join(bundleRoot, 'live', 'config', 'workflow-config.json');
    fs.writeFileSync(answersPath, JSON.stringify({
        AssistantLanguage: 'English',
        AssistantBrevity: 'concise',
        SourceOfTruth: 'Codex',
        EnforceNoAutoCommit: 'false',
        ClaudeOrchestratorFullAccess: 'false',
        TokenEconomyEnabled: 'true',
        ProviderMinimalism: 'true',
        CollectedVia: 'CLI_NONINTERACTIVE',
        ActiveAgentFiles: 'AGENTS.md'
    }, null, 2), 'utf8');

    const originalConsoleLog = console.log;
    console.log = () => undefined;
    try {
        handleInit(['--target-root', projectRoot], { name: 'garda-agent-orchestrator', version: '1.0.0' });
        const workflowConfig = JSON.parse(fs.readFileSync(workflowConfigPath, 'utf8'));
        assert.deepEqual(workflowConfig.review_execution_policy, {
            mode: 'strict_sequential'
        });
    } finally {
        console.log = originalConsoleLog;
        fs.rmSync(projectRoot, { recursive: true, force: true });
    }
});

test('handleInit preserves legacy compile-gate command into workflow config', () => {
    const repoRoot = findRepoRoot(__dirname);
    const { projectRoot, bundleRoot } = setupWorkspace(repoRoot);
    const answersPath = path.join(bundleRoot, 'runtime', 'init-answers.json');
    const commandsPath = path.join(bundleRoot, 'live', 'docs', 'agent-rules', '40-commands.md');
    const workflowConfigPath = path.join(bundleRoot, 'live', 'config', 'workflow-config.json');
    const compileCommand = 'python -m py_compile app.py';
    fs.mkdirSync(path.dirname(commandsPath), { recursive: true });
    fs.writeFileSync(answersPath, JSON.stringify({
        AssistantLanguage: 'English',
        AssistantBrevity: 'concise',
        SourceOfTruth: 'Codex',
        EnforceNoAutoCommit: 'false',
        ClaudeOrchestratorFullAccess: 'false',
        TokenEconomyEnabled: 'true',
        ProviderMinimalism: 'true',
        CollectedVia: 'CLI_NONINTERACTIVE',
        ActiveAgentFiles: 'AGENTS.md'
    }, null, 2), 'utf8');
    fs.writeFileSync(commandsPath, [
        '# Commands',
        '',
        '### Compile Gate (Mandatory)',
        '```bash',
        compileCommand,
        '```'
    ].join('\n'), 'utf8');

    const originalConsoleLog = console.log;
    console.log = () => undefined;
    try {
        handleInit(['--target-root', projectRoot], { name: 'garda-agent-orchestrator', version: '1.0.0' });
        const workflowConfig = JSON.parse(fs.readFileSync(workflowConfigPath, 'utf8'));
        const commandsContent = fs.readFileSync(commandsPath, 'utf8');
        assert.equal(workflowConfig.compile_gate.command, compileCommand);
        assert.ok(commandsContent.includes(compileCommand));
    } finally {
        console.log = originalConsoleLog;
        fs.rmSync(projectRoot, { recursive: true, force: true });
    }
});
