import * as fs from 'node:fs';
import * as path from 'node:path';
import { joinOrchestratorPath, resolvePathInsideRepo } from '../shared/helpers';

/** Task-owned copies can be discarded independently, even when their bytes are identical. */
export function resolveTaskReviewCopyDirectories(repoRoot: string, taskId: string): string[] {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(taskId) || taskId.length > 128) return [];
    return ['.reviewer-output-cache', '.review-context-cache']
        .map(name => joinOrchestratorPath(repoRoot, path.join('runtime', 'tmp', name, taskId)));
}

export function removeTaskReviewCopies(options: { repoRoot: string; taskId: string }): void {
    for (const directory of resolveTaskReviewCopyDirectories(options.repoRoot, options.taskId)) {
        if (!resolvePathInsideRepo(directory, options.repoRoot, { allowMissing: true, enforceInside: true })) continue;
        // Do not traverse a redirected cache parent, including links that remain inside the repository.
        const parent = path.dirname(directory);
        if (!fs.existsSync(parent)) continue;
        const actual = fs.realpathSync(parent);
        const expected = path.resolve(parent);
        if ((process.platform === 'win32' ? actual.toLowerCase() : actual)
            !== (process.platform === 'win32' ? expected.toLowerCase() : expected)) continue;
        fs.rmSync(directory, { recursive: true, force: true });
    }
}
