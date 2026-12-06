import type { WalkResult, WalkStep } from './navigator-walk';

/** Step payloads no verdict reducer reads. Raw measurements are reduced once by retainWalkEvidence (walk-report.ts);
 * growth keeps the phase timings. `reads` stays on sweep planning baselines, whose variants are built from them. */
const STEP_PAYLOADS = ['recordedWorkInput', 'reads', 'output', 'reason'];
const DIAGNOSTIC_PAYLOADS = ['runtime_descriptor_before', 'runtime_descriptor_after'];

/** One refusal per omitted field name: objects of one shape keep one shared layout instead of a closure per field. */
const refusals = new Map<string, () => never>();
function refusal(name: string): () => never {
    let getter = refusals.get(name);
    if (!getter) refusals.set(name, getter = () => { throw new Error('The compact merge record omits ' + name + '; retain it in walk-merge-records.ts'); });
    return getter;
}
/** An omitted field stays present as a refusal: a reducer that starts reading it fails the merge, never judges without it. */
export function omit<T extends object>(value: T, source: object, keys: readonly string[], owner: string): T {
    for (const key of keys) if (key in source) Object.defineProperty(value, key, { enumerable: true, configurable: true, get: refusal(owner + '.' + key) });
    return value;
}
/** A copy without the dropped fields (built, not deleted from, so it keeps a compact layout); they refuse to be read. */
function without(source: object, dropped: readonly string[], owner: string): Record<string, unknown> {
    return omit(Object.fromEntries(Object.entries(source).filter(([key]) => !dropped.includes(key))), source, dropped, owner);
}
function only(source: object, keep: readonly string[], owner: string): Record<string, unknown> {
    return without(source, Object.keys(source).filter(key => !keep.includes(key)), owner);
}

function compactStep(step: WalkStep, reads: boolean): WalkStep {
    const value = without(step, STEP_PAYLOADS.filter(key => !reads || key !== 'reads'), 'step');
    if (step.measurement) value.measurement = only(step.measurement, ['phases_ms'], 'measurement');
    if (step.diagnostic) {
        const diagnostic = without(step.diagnostic, DIAGNOSTIC_PAYLOADS, 'diagnostic'), timing: unknown = step.diagnostic.timing;
        if (timing && typeof timing === 'object') diagnostic.timing = only(timing, ['phases_ms'], 'diagnostic.timing');
        value.diagnostic = diagnostic;
    }
    return value as unknown as WalkStep;
}

/** Verdict reducers read an event's type; review economy also reads the required reviews a classification names.
 * Other events of one type and detail shape share one frozen entry whose details refuse to be read. */
const sharedEvents = new Map<string, WalkResult['events'][number]>();
function compactEvent(event: WalkResult['events'][number]): WalkResult['events'][number] {
    if (event.type === 'PREFLIGHT_CLASSIFIED') return { type: event.type, details: only(event.details, ['required_reviews'], 'event.details') };
    const keys = Object.keys(event.details), id = JSON.stringify([event.type, keys]);
    let value = sharedEvents.get(id);
    if (!value) sharedEvents.set(id, value = Object.freeze({ type: event.type, details: Object.freeze(omit({}, event.details, keys, 'event.details')) }));
    return value;
}

/** The record as the verdict reads it once its raw-measurement reducers are retained: a few hundred KB instead of
 * tens of MB, so the whole union stays in memory and each raw record is read and checksummed once. */
export function compactWalkResult(result: WalkResult, reads = false): WalkResult {
    return { ...result, steps: result.steps.map(step => compactStep(step, reads)),
        ...(result.events ? { events: result.events.map(compactEvent) } : {}),
        ...(result.nativeBudget ? { nativeBudget: compactWalkResult(result.nativeBudget, reads) } : {}) };
}
