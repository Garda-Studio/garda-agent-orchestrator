import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
    getPackageRootLockPath,
    withPackageRootLock
} from '../../../scripts/node-foundation/release-validation/package-root-lock';

const HOLDER_SCRIPT = [
    'const { withPackageRootLock } = require(process.argv[1]);',
    'withPackageRootLock(process.argv[2], () => {',
    "  process.stdout.write('held\\n');",
    '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.argv[3]));',
    '});',
    "process.stdout.write('released\\n');"
].join('\n');

function makeRoot(): string {
    return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gao-package-root-lock-')));
}

test('one repository root shares one temp-dir lock whatever its spelling, other roots do not', () => {
    const root = makeRoot();
    const other = makeRoot();
    try {
        fs.mkdirSync(path.join(root, 'child'));
        const respelled = path.join(root, 'child', '..');
        assert.equal(getPackageRootLockPath(respelled), getPackageRootLockPath(root));
        assert.notEqual(getPackageRootLockPath(other), getPackageRootLockPath(root));
        assert.equal(path.dirname(getPackageRootLockPath(root)), path.resolve(os.tmpdir()));
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
        fs.rmSync(other, { recursive: true, force: true });
    }
});

test('the lock is held for the whole operation and released after success and failure', () => {
    const root = makeRoot();
    const lockPath = getPackageRootLockPath(root);
    try {
        assert.equal(fs.existsSync(lockPath), false);
        assert.equal(withPackageRootLock(root, () => {
            assert.equal(fs.existsSync(lockPath), true);
            return 'done';
        }), 'done');
        assert.equal(fs.existsSync(lockPath), false);
        assert.throws(() => withPackageRootLock(root, () => {
            assert.equal(fs.existsSync(lockPath), true);
            throw new Error('operation failed');
        }), /operation failed/u);
        assert.equal(fs.existsSync(lockPath), false);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('a second process waits until the first process releases the lock', async () => {
    const root = makeRoot();
    const holdMs = 1500;
    const holder = spawn(process.execPath, [
        '-e', HOLDER_SCRIPT, require.resolve('../../../scripts/node-foundation/release-validation/package-root-lock'), root, String(holdMs)
    ], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    try {
        let output = '';
        const closed = new Promise<number | null>((resolve) => holder.once('close', resolve));
        await new Promise<void>((resolve, reject) => {
            holder.stdout.on('data', (chunk: Buffer) => {
                output += chunk.toString('utf8');
                if (output.includes('held\n')) resolve();
            });
            holder.once('error', reject);
            holder.once('exit', () => reject(new Error(`holder exited before taking the lock: ${output}`)));
        });
        const waitStarted = Date.now();
        // Blocks this process until the holder leaves: an unserialized acquisition would return immediately.
        const waitedMs = withPackageRootLock(root, () => Date.now() - waitStarted);
        assert.ok(waitedMs >= 500, `the lock must stay exclusive across processes, waited ${waitedMs} ms`);
        assert.equal(await closed, 0);
        assert.ok(output.includes('released\n'));
        assert.equal(fs.existsSync(getPackageRootLockPath(root)), false);
    } finally {
        holder.kill();
        fs.rmSync(root, { recursive: true, force: true });
    }
});
