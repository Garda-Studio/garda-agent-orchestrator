#!/usr/bin/env node
'use strict';

const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { writeSync } = require('node:fs');
const path = require('node:path');

const MAX_SAMPLE_COUNT = 30;
const taskId = process.argv[2];
const repoRoot = path.resolve(process.argv[3] || '.');
const sampleCount = Number(process.argv[4] || 6);
if (!taskId || !Number.isInteger(sampleCount) || sampleCount < 6 || sampleCount > MAX_SAMPLE_COUNT) {
    process.stderr.write(`Usage: node scripts/benchmark-next-step.cjs <task-id> [repo-root] [sample-count=6..${MAX_SAMPLE_COUNT}]\n`);
    process.exit(2);
}

const cliPath = path.resolve(__dirname, '..', 'bin', 'garda.js');
const durationsMs = [];
let expectedOutput = null;
let route = null;
function runSample(index, phases) {
    const env = { ...process.env };
    delete env.GARDA_NEXT_STEP_TIMING;
    if (index === 0) env.NODE_DISABLE_COMPILE_CACHE = '1';
    if (phases) env.GARDA_NEXT_STEP_TIMING = '1';
    const startedAt = process.hrtime.bigint();
    const run = spawnSync(process.execPath, [
        cliPath, 'next-step', taskId, '--repo-root', repoRoot, '--as-json'
    ], {
        cwd: repoRoot,
        env,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024
    });
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    if (run.error || run.status !== 0) {
        // Preserve both output streams before exiting, including CLI errors
        // returned as JSON on stdout.
        writeSync(2, `next-step sample ${index + 1} failed (exit ${run.status}, signal ${run.signal || 'none'})\n`
            + String(run.error || '') + run.stderr + run.stdout);
        process.exit(run.status || 1);
    }
    const parsed = JSON.parse(run.stdout);
    const { generated_utc: _generatedUtc, ...stableOutput } = parsed;
    const normalizedOutput = JSON.stringify(stableOutput);
    if (expectedOutput !== null && normalizedOutput !== expectedOutput) {
        writeSync(2, `next-step output changed between samples 1 and ${index + 1}\n`
            + `sample 1: ${expectedOutput}\nsample ${index + 1}: ${normalizedOutput}\n`);
        process.exit(1);
    }
    expectedOutput = normalizedOutput;
    route = parsed.next_gate;
    return { durationMs: Math.round(durationMs), stderr: run.stderr };
}
for (let index = 0; index < sampleCount; index += 1) {
    durationsMs.push(runSample(index, false).durationMs);
}
const timingMarker = 'GARDA_NEXT_STEP_TIMING ';
const phasePass = runSample(sampleCount, true);
const timingLine = phasePass.stderr.split(/\r?\n/u).find(line => line.startsWith(timingMarker));
const phaseSamples = [timingLine ? JSON.parse(timingLine.slice(timingMarker.length)) : null];

const laterSamples = durationsMs.slice(1).sort((left, right) => left - right);
const medianIndex = Math.floor(laterSamples.length / 2);
const medianMs = laterSamples.length % 2 === 0
    ? (laterSamples[medianIndex - 1] + laterSamples[medianIndex]) / 2
    : laterSamples[medianIndex];
const result = {
    task_id: taskId,
    route,
    node_version: process.version,
    process_count: sampleCount,
    first_ms: durationsMs[0],
    cold_process_ms: durationsMs[0],
    warm_process_median_ms: medianMs,
    phase_samples: phaseSamples,
    phase_note: 'A separate process collects overlapping phases. Wall samples are plain. The cold sample disables only the Node compile cache.',
    subsequent_ms: durationsMs.slice(1),
    subsequent_median_ms: medianMs,
    subsequent_range_ms: [laterSamples[0], laterSamples[laterSamples.length - 1]],
    output_equivalent: true,
    excluded_volatile_fields: ['generated_utc'],
    normalized_output_sha256: createHash('sha256').update(expectedOutput).digest('hex')
};
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
