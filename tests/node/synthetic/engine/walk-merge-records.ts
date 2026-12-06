import type { WalkResult, WalkStep } from './navigator-walk';

/** Step payloads no verdict reducer reads. Raw measurements are reduced once by retainWalkEvidence (walk-report.ts);
 * growth keeps the phase timings. `reads` stays on sweep planning baselines, whose variants are built from them. */
const STEP_PAYLOADS = ['recordedWorkInput', 'reads', 'output', 'reason'];
const DIAGNOSTIC_PAYLOADS = ['runtime_descriptor_before', 'runtime_descriptor_after'];

/** An omitted field stays present as a refusal: a reducer that starts reading it fails the merge, never judges without it. */
function omit<T extends object>(value: T, source: object, keys: readonly string[], owner: string): T {
    for (const key of keys) if (key in source) Object.defineProperty(value, key, { enumerable: true, configurable: true,
        get: () => { throw new Error('The compact merge record omits ' + owner + '.' + key + '; retain it in walk-merge-records.ts'); } });
    return value;
}
function only(source: object, keep: readonly string[], owner: string): Record<string, unknown> {
    const value = Object.fromEntries(Object.entries(source).filter(([key]) => keep.includes(key)));
    return omit(value, source, Object.keys(source).filter(key => !keep.includes(key)), owner);
}

function compactStep(step: WalkStep, reads: boolean): WalkStep {
    const value: Record<string, unknown> = { ...step }, dropped = STEP_PAYLOADS.filter(key => !reads || key !== 'reads');
    for (const key of dropped) delete value[key];
    if (step.measurement) value.measurement = only(step.measurement, ['phases_ms'], 'measurement');
    if (step.diagnostic) {
        const diagnostic: Record<string, unknown> = { ...step.diagnostic };
        for (const key of DIAGNOSTIC_PAYLOADS) delete diagnostic[key];
        const timing: unknown = step.diagnostic.timing;
        if (timing && typeof timing === 'object') diagnostic.timing = only(timing, ['phases_ms'], 'diagnostic.timing');
        value.diagnostic = omit(diagnostic, step.diagnostic, DIAGNOSTIC_PAYLOADS, 'diagnostic');
    }
    return omit(value, step, dropped, 'step') as unknown as WalkStep;
}

/** The record as the verdict reads it once its raw-measurement reducers are retained: a few hundred KB instead of
 * tens of MB, so the whole union stays in memory and each raw record is read and checksummed once. */
export function compactWalkResult(result: WalkResult, reads = false): WalkResult {
    return { ...result, steps: result.steps.map(step => compactStep(step, reads)),
        ...(result.nativeBudget ? { nativeBudget: compactWalkResult(result.nativeBudget, reads) } : {}) };
}
