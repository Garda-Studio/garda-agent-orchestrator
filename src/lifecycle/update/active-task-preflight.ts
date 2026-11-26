import * as path from 'node:path';
import { resolveBundleNameForTarget } from '../../core/constants';
import { resolveActiveTaskIds } from '../../core/active-task-state';

export function assertNoActiveTasksBeforeUpdateApply(
    targetRoot: string,
    deployedBundleRoot = path.join(targetRoot, resolveBundleNameForTarget(targetRoot))
): void {
    const discoveryErrors: string[] = [];
    const activeTaskIds = resolveActiveTaskIds(targetRoot, deployedBundleRoot, undefined, {
        onDiscoveryError(error) {
            discoveryErrors.push(error instanceof Error ? error.message : String(error));
        }
    });
    const finishTasks = [...activeTaskIds].sort().map(taskId =>
        `Finish task ${taskId} (or bring it to DONE / a terminal state) on the current Garda version, then run update again.`).join(' ');
    if (discoveryErrors.length > 0) {
        throw new Error('Active task discovery is unknown, so update is refused. '
            + discoveryErrors.join(' ') + ' '
            + 'Restore readable, project-local task state. '
            + (finishTasks || 'Finish any active tasks on the current Garda version, then run update again.'));
    }
    if (finishTasks) {
        throw new Error('Update refused because the project has active tasks. ' + finishTasks);
    }
}
