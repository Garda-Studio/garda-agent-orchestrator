import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { cloneFrozenJson } from './immutable-json';
import { countNextStepWork, describeProcessInputs } from './next-step-measurement';
import type { InvocationReadMemoKey } from './invocation-read-observation';

interface GuardFrame { active: boolean }
const guard = new AsyncLocalStorage<GuardFrame>();
const nativePermit = new AsyncLocalStorage<boolean>();
let guardInstalled = false;

export class UnrecordedDerivationIoError extends Error {
    constructor(readonly operation: string) { super('Unrecorded derivation I/O: ' + operation); }
}
function nativeAccess(operation: string): void {
    if (guard.getStore()?.active && !nativePermit.getStore()) throw new UnrecordedDerivationIoError(operation);
}

/** Install before application imports capture native aliases. */
export function installDerivationIoGuard(): void {
    if (guardInstalled) return;
    guardInstalled = true;
    const wrap = (owner: object, name: string, label: string): void => {
        const descriptor = Object.getOwnPropertyDescriptor(owner, name);
        if (!descriptor || !('value' in descriptor) || typeof descriptor.value !== 'function') return;
        const original = descriptor.value as (...args: unknown[]) => unknown;
        const wrapped = function (this: unknown, ...args: unknown[]): unknown {
            nativeAccess(label);
            return Reflect.apply(original, this, args);
        };
        // Preserve realpathSync.native without invoking an accessor or touching call arguments.
        const native = Object.getOwnPropertyDescriptor(original, 'native');
        if (native) Object.defineProperty(wrapped, 'native', native);
        try { Object.defineProperty(owner, name, { ...descriptor, value: wrapped }); }
        catch { /* Keep the remaining native operations guarded. */ }
        if (native) wrap(wrapped, 'native', label + '.native');
    };
    const fs = require('node:fs') as Record<string, unknown>;
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(fs))) {
        if ('value' in descriptor && typeof descriptor.value === 'function'
            && (name.endsWith('Sync') || ['watch', 'watchFile', 'createReadStream', 'createWriteStream'].includes(name)))
            wrap(fs, name, 'fs.' + name);
    }
    const directory = Object.getOwnPropertyDescriptor(fs, 'Dir')?.value as { prototype?: object } | undefined;
    if (directory?.prototype) for (const name of ['readSync', 'closeSync']) wrap(directory.prototype, name, 'fs.Dir.' + name);
    const childProcess = require('node:child_process') as object;
    for (const name of ['execSync', 'execFileSync', 'spawnSync', 'exec', 'execFile', 'spawn', 'fork'])
        wrap(childProcess, name, 'child_process.' + name);
}

function digest(text: string): string { return createHash('sha256').update(text).digest('hex'); }
function stableDescription(value: unknown): string | null {
    const result = describeProcessInputs(value, kind => countNextStepWork('visit:derivation_descriptor_' + kind));
    return result.opaque ? null : result.text;
}
export function fingerprintObservationData(value: unknown): string {
    const described = stableDescription(value);
    if (described === null) throw new Error('Opaque observation data cannot be fingerprinted.');
    return digest(described);
}
/** Allow native I/O only inside adapters that register their own invocation dependencies. */
export function withDerivationIoPermit<T>(read: () => T): T {
    return guard.getStore()?.active ? nativePermit.run(true, read) : read();
}

/** Guard the synchronous plan and close its scope before any asynchronous work can inherit it. */
export function withClosedDerivationIoGuard<T>(derive: () => T): T {
    const frame: GuardFrame = { active: true };
    try { return guard.run(frame, derive); }
    finally { frame.active = false; }
}

export type ClosedObservationPlan = { readonly operation: 'json-parse'; readonly text: string }
    | { readonly operation: 'copy-json'; readonly value: unknown }
    | { readonly operation: 'quality-artifact-json'; readonly path: string; readonly text: string; readonly sha256: string };

let closedPlanMemo: InvocationReadMemoKey<unknown> | undefined;

function runClosedPlan(input: ClosedObservationPlan, key: string,
    registry: typeof import('./invocation-read-observation'),
    files: typeof import('./invocation-file-observation')): unknown {
    if (input.operation === 'quality-artifact-json') {
        const bytes = files.readInvocationFileContent(input.path);
        if (bytes && bytes.sha256 !== input.sha256) throw new Error('Quality JSON bytes differ from the captured artifact.');
    }
    closedPlanMemo ??= registry.createInvocationReadMemoKey<unknown>('closed-observation-plan-v1');
    return registry.memoizeInvocationRead(closedPlanMemo, key, () => {
        if (input.operation === 'json-parse' || input.operation === 'quality-artifact-json') {
            countNextStepWork('derive:closed_quality_json_parse');
            return cloneFrozenJson(JSON.parse(input.text) as unknown);
        }
        if (input.operation === 'copy-json') return cloneFrozenJson(input.value);
        throw new Error('Unknown closed observation plan.');
    }).value;
}

/** Minimal sealed pure-data nodes. Further nodes need module-owned implementations, not a trust flag. */
export function executeClosedObservationPlan(plan: ClosedObservationPlan): unknown {
    const description = stableDescription(plan);
    if (description === null) throw new Error('Closed observation plans require data-only inputs.');
    const input = cloneFrozenJson(plan);
    // Resolve the fixed code modules before entering the guard. Node may read their source.
    const registry = require('./invocation-read-observation') as typeof import('./invocation-read-observation');
    const files = require('./invocation-file-observation') as typeof import('./invocation-file-observation');
    return cloneFrozenJson(withClosedDerivationIoGuard(() => runClosedPlan(input, description, registry, files)));
}

installDerivationIoGuard();

/** Deterministic loader edges for the fixed operations, before a cross-process code identity is captured. */
export function prepareClosedObservationPlanModules(): void {
    require('./invocation-read-observation');
    require('./invocation-file-observation');
}
