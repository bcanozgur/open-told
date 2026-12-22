import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface Found {
  path: string;
  size: number;
  modified: number;
}

/** Files under `dir` whose name matches. A missing or unreadable folder is an empty one. */
export function findFiles(dir: string, name: RegExp, skipDir?: RegExp): Found[] {
  const out: Found[] = [];
  const walk = (d: string) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const path = join(d, e.name);
      if (e.isDirectory()) {
        if (!skipDir?.test(e.name)) walk(path);
      } else if (e.isFile() && name.test(e.name)) {
        try {
          const s = statSync(path);
          out.push({ path, size: s.size, modified: s.mtimeMs });
        } catch {
          // deleted between listing and stat
        }
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

const CHUNK = 1 << 20;

/** Calls `onChunk` with a file's bytes in order until it returns false. */
export function readChunks(path: string, onChunk: (chunk: Buffer, last: boolean) => boolean, chunkSize = CHUNK): void {
  const fd = openSync(path, 'r');
  try {
    for (;;) {
      const buf = Buffer.allocUnsafe(chunkSize);
      const n = readSync(fd, buf, 0, chunkSize, null);
      if (!onChunk(buf.subarray(0, n), n === 0) || n === 0) return;
    }
  } finally {
    closeSync(fd);
  }
}

/** Splits a stream of bytes into lines. `onLine` returns false to stop. */
export class LineSplitter {
  #rest: Buffer[] = [];
  #onLine: (line: Buffer) => boolean;
  stopped = false;

  constructor(onLine: (line: Buffer) => boolean) {
    this.#onLine = onLine;
  }

  push(chunk: Buffer): boolean {
    let start = 0;
    while (!this.stopped) {
      const end = chunk.indexOf(10, start);
      if (end < 0) break;
      let line = chunk.subarray(start, end);
      if (this.#rest.length) {
        line = Buffer.concat([...this.#rest, line]);
        this.#rest = [];
      }
      start = end + 1;
      if (!this.#onLine(line)) this.stopped = true;
    }
    if (!this.stopped && start < chunk.length) this.#rest.push(Buffer.from(chunk.subarray(start)));
    return !this.stopped;
  }

  /** The last line, when the file doesn't end in a newline. */
  end(): void {
    if (this.stopped || !this.#rest.length) return;
    this.#onLine(Buffer.concat(this.#rest));
    this.#rest = [];
  }
}

export function readLines(path: string, onLine: (line: Buffer) => boolean): void {
  const lines = new LineSplitter(onLine);
  readChunks(path, (chunk, last) => {
    if (last) lines.end();
    return lines.push(chunk);
  });
}

export function parseJson(line: Buffer | string): any {
  try {
    return JSON.parse(typeof line === 'string' ? line : line.toString('utf8'));
  } catch {
    return undefined;
  }
}
