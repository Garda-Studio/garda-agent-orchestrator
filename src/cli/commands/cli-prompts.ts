import * as readline from 'node:readline';
import { DEFAULT_AGENTS_MD_SOURCE_OF_TRUTH, SOURCE_OF_TRUTH_VALUES } from '../../core/constants';
import { green, red, yellow } from './cli-colors';
import type { PromptSingleSelectConfig, PromptSingleSelectOption } from './cli-types';

export function sourceOfTruthPrompt(defaultValue: string): PromptSingleSelectConfig {
    const label = (value: string) => value === DEFAULT_AGENTS_MD_SOURCE_OF_TRUTH ? `${value} (AGENTS.md)` : value;
    return {
        title: 'Set primary source-of-truth entrypoint',
        defaultLabel: label(defaultValue),
        defaultValue,
        options: SOURCE_OF_TRUTH_VALUES.map(value => ({ value, label: label(value) }))
    };
}

export function claudeOrchestratorAccessPrompt(enabled: boolean): PromptSingleSelectConfig {
    return {
        title: 'Allow Claude Code to run Garda, git diff/log and grep without asking each time?',
        defaultLabel: enabled ? 'Yes' : 'No',
        defaultValue: enabled ? 'true' : 'false',
        options: [
            { label: 'No', value: 'false' },
            { label: 'Yes', value: 'true' }
        ]
    };
}

export function supportsInteractivePrompts(): boolean {
    return Boolean(process.stdin && process.stdout && process.stdin.isTTY && process.stdout.isTTY);
}

export function readLineInput(promptText: string): Promise<string> {
    return new Promise<string>((resolve): void => {
        const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout
        });
        rl.question(promptText, (value: string): void => {
            rl.close();
            resolve(String(value || '').trim());
        });
    });
}

export async function promptTextInput(title: string, defaultValue: string): Promise<string> {
    const answer = await readLineInput(`${yellow(`${title} [default: ${defaultValue}]:`)} `);
    const resolvedValue = answer || defaultValue;
    console.log(green(`Selected: ${resolvedValue}`));
    return resolvedValue;
}

export async function promptSingleSelect(config: PromptSingleSelectConfig): Promise<string> {
    const { title, defaultLabel, options, defaultValue } = config;
    if (!supportsInteractivePrompts()) {
        throw new Error('Interactive setup requires a TTY terminal.');
    }
    const defaultIndex = Math.max(0, options.findIndex((option: PromptSingleSelectOption): boolean => option.value === defaultValue));
    console.log(yellow(title));
    console.log(`Default: ${defaultLabel}.`);
    options.forEach((option: PromptSingleSelectOption, index: number): void => {
        console.log(`  ${index + 1}. ${option.label}`);
    });
    while (true) {
        const answer = await readLineInput(`Select option [1-${options.length}] (Enter = ${defaultIndex + 1}): `);
        if (!answer) {
            console.log(green(`Selected: ${options[defaultIndex].label}`));
            return options[defaultIndex].value;
        }
        if (/^\d+$/.test(answer)) {
            const numericIndex = Number.parseInt(answer, 10) - 1;
            if (numericIndex >= 0 && numericIndex < options.length) {
                console.log(green(`Selected: ${options[numericIndex].label}`));
                return options[numericIndex].value;
            }
        }
        console.log(red(`Invalid selection. Enter a number between 1 and ${options.length}.`));
    }
}
