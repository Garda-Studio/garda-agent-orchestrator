import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** Only Git output belongs in this digest. A spawn result also contains a changing child pid. */
export function walkWorkspaceFingerprint(root: string, status: string, diff: string): string {
    const untracked = status.split('\0').filter(entry => entry.startsWith('?? ')).map(entry => {
        const relative = entry.slice(3), file = path.resolve(root, relative);
        if (path.relative(root, file).startsWith('..')) throw new Error('Untracked walk path escapes the fixture');
        const stat = fs.lstatSync(file);
        const content = stat.isSymbolicLink() ? fs.readlinkSync(file) : fs.readFileSync(file);
        return [relative, createHash('sha256').update(content).digest('hex')];
    });
    return createHash('sha256').update(JSON.stringify({ status, diff, untracked })).digest('hex');
}

/** Metadata events and changing command hashes cannot make an unchanged multi-gate cycle look like progress. */
export class WalkProgressGuard {
    private readonly visits = new Map<string, number>();
    constructor(private readonly limit = 3) {}
    observe(workspace: string, gate: string | null, lane: string, action: string, taskId = ''): boolean {
        const key = JSON.stringify([taskId, workspace, gate, lane, action]);
        const count = (this.visits.get(key) ?? 0) + 1;
        this.visits.set(key, count);
        return count > this.limit;
    }
}
