'use strict';

const childProcess = require('node:child_process');
const { verifyCiCommitEvidence } = require('./manual-ci-evidence.cjs');

const MAX_CI_EVIDENCE_BYTES = 16 * 1024 * 1024;
// GitHub answers transient 5xx for large job histories; retry before failing the release closed.
const CI_EVIDENCE_RETRY_DELAYS_MS = [2000, 5000, 10000, 20000];

function sleepSync(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function fetchCiEvidence(endpoint, paginate = false, retryDelaysMs = CI_EVIDENCE_RETRY_DELAYS_MS) {
    const args = ['api', '--hostname', 'github.com', endpoint];
    if (paginate) args.push('--paginate', '--slurp');
    for (let attempt = 0; ; attempt += 1) {
        const result = childProcess.spawnSync('gh', args, {
            encoding: 'utf8', windowsHide: true, maxBuffer: MAX_CI_EVIDENCE_BYTES
        });
        if (!result.error && result.status === 0) return JSON.parse(result.stdout);
        if (attempt >= retryDelaysMs.length) throw new Error('Authenticated GitHub CI evidence is unavailable.');
        sleepSync(retryDelaysMs[attempt]);
    }
}

function verifyCiRun(runId, commit, repository, dependencies = {}) {
    const canonicalId = typeof runId === 'number' ? String(runId) : runId;
    if (typeof canonicalId !== 'string' || !/^[1-9][0-9]*$/u.test(canonicalId) ||
        !Number.isSafeInteger(Number(canonicalId))) {
        throw new Error('CI run ID must be a positive safe integer.');
    }
    const retryDelaysMs = dependencies.retryDelaysMs || CI_EVIDENCE_RETRY_DELAYS_MS;
    return verifyCiCommitEvidence(dependencies.root || process.cwd(),
        { ciRunId: Number(canonicalId), commit, repository },
        dependencies.now || new Date(),
        dependencies.fetch || ((endpoint, paginate) => fetchCiEvidence(endpoint, paginate, retryDelaysMs)));
}

module.exports = { fetchCiEvidence, verifyCiRun };
