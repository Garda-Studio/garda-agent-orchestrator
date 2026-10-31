import * as fs from 'node:fs';
import * as path from 'node:path';

/** Restore content in place. Unchanged native directory/file identities are part of authenticated evidence. */
export function restoreWalkCheckpoint(snapshot: string, target: string): void {
    const root = fs.realpathSync.native(target);
    const inside = (file: string) => {
        const relative = path.relative(root, file);
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Unsafe checkpoint child: ' + file);
    };
    const restore = (from: string, to: string) => {
        const names = new Set(fs.readdirSync(from));
        for (const name of fs.readdirSync(to)) if (!names.has(name)) {
            const file = path.join(to, name); inside(file);
            fs.rmSync(file, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        }
        for (const name of names) {
            const source = path.join(from, name), destination = path.join(to, name); inside(destination);
            const stat = fs.lstatSync(source);
            if (stat.isSymbolicLink()) throw new Error('Checkpoint contains a symbolic link');
            let current: fs.Stats | null = null;
            try { current = fs.lstatSync(destination); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
            if (current && (current.isSymbolicLink() || current.isDirectory() !== stat.isDirectory())) {
                fs.rmSync(destination, { recursive: true, force: true }); current = null;
            }
            if (stat.isDirectory()) {
                if (!current) fs.mkdirSync(destination);
                restore(source, destination);
            } else if (stat.isFile()) {
                const bytes = fs.readFileSync(source);
                if (!current || current.size !== bytes.length || !fs.readFileSync(destination).equals(bytes)) {
                    fs.writeFileSync(destination, bytes);
                    fs.chmodSync(destination, stat.mode);
                    fs.utimesSync(destination, stat.atime, stat.mtime);
                }
            } else throw new Error('Checkpoint contains a non-regular input');
        }
    };
    restore(snapshot, root);
}
