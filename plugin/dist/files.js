import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
/** Files under `dir` whose name matches. A missing or unreadable folder is an empty one. */
export function findFiles(dir, name, skipDir) {
    const out = [];
    const walk = (d) => {
        let entries;
        try {
            entries = readdirSync(d, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const e of entries) {
            const path = join(d, e.name);
            if (e.isDirectory()) {
                if (!skipDir?.test(e.name))
                    walk(path);
            }
            else if (e.isFile() && name.test(e.name)) {
                try {
                    const s = statSync(path);
                    out.push({ path, size: s.size, modified: s.mtimeMs });
                }
                catch {
                    // deleted between listing and stat
                }
            }
        }
    };
    if (existsSync(dir))
        walk(dir);
    return out;
}
const CHUNK = 1 << 20;
/** Calls `onChunk` with a file's bytes in order until it returns false. */
export function readChunks(path, onChunk, chunkSize = CHUNK) {
    const fd = openSync(path, 'r');
    try {
        for (;;) {
            const buf = Buffer.allocUnsafe(chunkSize);
            const n = readSync(fd, buf, 0, chunkSize, null);
            if (!onChunk(buf.subarray(0, n), n === 0) || n === 0)
                return;
        }
    }
    finally {
        closeSync(fd);
    }
}
/** Splits a stream of bytes into lines. `onLine` returns false to stop. */
export class LineSplitter {
    #rest = [];
    #onLine;
    stopped = false;
    constructor(onLine) {
        this.#onLine = onLine;
    }
    push(chunk) {
        let start = 0;
        while (!this.stopped) {
            const end = chunk.indexOf(10, start);
            if (end < 0)
                break;
            let line = chunk.subarray(start, end);
            if (this.#rest.length) {
                line = Buffer.concat([...this.#rest, line]);
                this.#rest = [];
            }
            start = end + 1;
            if (!this.#onLine(line))
                this.stopped = true;
        }
        if (!this.stopped && start < chunk.length)
            this.#rest.push(Buffer.from(chunk.subarray(start)));
        return !this.stopped;
    }
    /** The last line, when the file doesn't end in a newline. */
    end() {
        if (this.stopped || !this.#rest.length)
            return;
        this.#onLine(Buffer.concat(this.#rest));
        this.#rest = [];
    }
}
export function readLines(path, onLine) {
    const lines = new LineSplitter(onLine);
    readChunks(path, (chunk, last) => {
        if (last)
            lines.end();
        return lines.push(chunk);
    });
}
export function parseJson(line) {
    try {
        return JSON.parse(typeof line === 'string' ? line : line.toString('utf8'));
    }
    catch {
        return undefined;
    }
}
