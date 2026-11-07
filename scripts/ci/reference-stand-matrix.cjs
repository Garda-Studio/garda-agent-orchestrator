'use strict';
const fs = require('node:fs');

function referenceStandMatrix(env) {
    const total = Number(env.STAND_SHARDS || '16');
    const selected = env.STAND_ONLY_SHARD ? Number(env.STAND_ONLY_SHARD) : null;
    if (!Number.isSafeInteger(total) || total < 1 || total > 128) throw new Error('shards must be 1..128 (at most 256 matrix jobs)');
    if (selected !== null && (!Number.isSafeInteger(selected) || selected < 1 || selected > total)) throw new Error('only_shard must be 1..shards');
    if (!['full', 'sweep'].includes(env.STAND_LEVEL)) throw new Error('level must be full or sweep');
    if (!['linux', 'windows', 'both'].includes(env.STAND_OS)) throw new Error('os must be linux, windows or both');
    if (!['rotation', 'all'].includes(env.STAND_REVIEW_STACKS)) throw new Error('review_stacks must be rotation or all');
    if (!['Codex', 'Claude'].includes(env.STAND_PROVIDER)) throw new Error('provider must be Codex or Claude');
    const seed = Number(env.STAND_SEED);
    if (!/^\d+$/u.test(env.STAND_SEED) || !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('seed must be uint32');
    const systems = [{ os: 'linux', runner: 'ubuntu-latest' }, { os: 'windows', runner: 'windows-latest' }]
        .filter(system => env.STAND_OS === 'both' || env.STAND_OS === system.os);
    return { shards: { include: systems.flatMap(system => Array.from({ length: total }, (_, offset) => offset + 1)
        .filter(index => selected === null || selected === index).map(index => ({ ...system, shard: index, total }))) },
    systems: { include: systems } };
}
module.exports = { referenceStandMatrix };
if (require.main === module) {
    const matrix = referenceStandMatrix(process.env);
    fs.appendFileSync(process.env.GITHUB_OUTPUT, 'shards=' + JSON.stringify(matrix.shards) + '\nsystems=' + JSON.stringify(matrix.systems) + '\n');
}
