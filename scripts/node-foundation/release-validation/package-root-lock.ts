import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { withBuildRootLock } from '../build';

function canonicalRepositoryRoot(repoRoot: string): string {
    const resolved = path.resolve(repoRoot);
    let canonical = resolved;
    try {
        canonical = fs.realpathSync.native(resolved);
    } catch {
        // A root that does not exist yet still gets a stable spelling-based key.
    }
    return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

/**
 * Base path of the cross-process lock that guards one repository's package surface.
 * The lock lives in the OS temp directory so that it never appears in the worktree that it protects.
 */
export function resolvePackageRootLockBase(repoRoot: string): string {
    const digest = crypto.createHash('sha256').update(canonicalRepositoryRoot(repoRoot)).digest('hex').slice(0, 16);
    return path.join(os.tmpdir(), `garda-package-root-${digest}`);
}

export function getPackageRootLockPath(repoRoot: string): string {
    return `${resolvePackageRootLockBase(repoRoot)}.lock`;
}

/**
 * Serializes every process that mutates the packed surface of a repository root (the publish runtime and the
 * generated legacy `template/CLAUDE.md`) with every process that reads that surface (`npm pack` listings and
 * fixture copies), so that a reader never observes a transient file that another process is about to remove.
 * The lock is not reentrant: operations must not nest calls for the same repository root.
 */
export function withPackageRootLock<T>(repoRoot: string, operation: () => T): T {
    return withBuildRootLock(resolvePackageRootLockBase(repoRoot), operation);
}
