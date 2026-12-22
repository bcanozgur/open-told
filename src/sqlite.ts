import { copyFileSync, existsSync, mkdtempSync, openSync, closeSync, rmSync, writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';

let ctor: typeof DatabaseSync | null | undefined;

/** node:sqlite, or null on a Node that doesn't have it. */
export function sqlite(): typeof DatabaseSync | null {
  if (ctor !== undefined) return ctor;
  const warn = process.emitWarning;
  try {
    // Loading the module prints an "experimental" warning that says nothing to the reader of a report.
    process.emitWarning = () => {};
    ctor = createRequire(import.meta.url)('node:sqlite').DatabaseSync as typeof DatabaseSync;
  } catch {
    ctor = null;
  } finally {
    process.emitWarning = warn;
  }
  return ctor;
}

/** Whether this Node opens `file:` addresses, which is how a database is opened as immutable (22.15+, 23.10+). */
export function opensImmutable(version = process.versions.node): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major > 23 || (major === 23 && minor >= 10) || (major === 22 && minor >= 15);
}

export class NeedsNewerNode extends Error {}

/**
 * Runs `use` on another program's database and leaves no trace of it.
 *
 * These databases are in WAL mode, and an ordinary read-only connection creates `-wal` and `-shm`
 * files beside one that is closed. So:
 *  - in use (both files exist): an ordinary read-only connection, which creates nothing;
 *  - closed: opened as immutable, which creates nothing either;
 *  - closed, on a Node that can't do that: a private temporary copy, if `mayCopy` allows it.
 */
export function withDatabase<T>(path: string, mayCopy: boolean, use: (db: DatabaseSync) => T): T {
  const Database = sqlite();
  if (!Database) throw new NeedsNewerNode();
  const run = (address: string): T => {
    const db = new Database(address, { readOnly: true });
    try {
      return use(db);
    } finally {
      db.close();
    }
  };
  if (existsSync(path + '-wal') && existsSync(path + '-shm')) return run(path);
  if (opensImmutable()) return run(pathToFileURL(path).href + '?immutable=1');
  if (!mayCopy) throw new NeedsNewerNode();

  const dir = mkdtempSync(join(tmpdir(), 'open-told-'));
  try {
    const copy = join(dir, 'copy.db');
    copyFileSync(path, copy);
    // Bytes 18 and 19 say "WAL"; 1 says "rollback journal", which needs no side files.
    const fd = openSync(copy, 'r+');
    writeSync(fd, Buffer.from([1, 1]), 0, 2, 18);
    closeSync(fd);
    return run(copy);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
