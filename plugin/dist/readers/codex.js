import { join } from 'node:path';
import { Decompress } from '../fzstd.js';
import { findFiles, LineSplitter, parseJson, readChunks } from '../files.js';
const NEEDLES = ['"type":"message","role":"user"', '"type":"session_meta"', '"type":"turn_context"', '"type":"world_state"', '"type":"token_count"'].map((s) => Buffer.from(s));
/** Enough to get past the opening records of any session seen so far. */
const MAX_BYTES = 8 << 20;
export function readCodex({ home, env, onProgress }) {
    const root = env.CODEX_HOME || join(home, '.codex');
    const files = ['sessions', 'archived_sessions'].flatMap((d) => findFiles(join(root, d), /\.jsonl(\.zst)?$/));
    const snapshots = [];
    const seen = new Set();
    let unreadable = 0;
    files.forEach((file, i) => {
        try {
            const found = readSession(file.path);
            if (found && !seen.has(found.key)) {
                seen.add(found.key);
                snapshots.push(found.snapshot);
            }
        }
        catch {
            unreadable++;
        }
        onProgress?.(i + 1, files.length);
    });
    return { agent: 'codex', snapshots, unreadable };
}
function readSession(path) {
    let meta;
    let model = null;
    let version = null;
    const items = new Map();
    const recorded = new Set();
    const add = (item) => {
        const key = `${item.kind} ${item.name}`;
        if (!items.has(key))
            items.set(key, item);
    };
    let bytes = 0;
    const lines = new LineSplitter((line) => {
        bytes += line.length;
        if (bytes > MAX_BYTES)
            return false;
        const head = line.subarray(0, 300);
        if (!NEEDLES.some((n) => head.includes(n)))
            return true;
        const o = parseJson(line);
        const p = o?.payload ?? {};
        if (o?.type === 'session_meta' && !meta) {
            meta = p;
            // Subagents and the automatic reviewer get prompts of their own.
            if (p.source && typeof p.source === 'object')
                return false;
            version = p.cli_version ?? null;
            const base = p.base_instructions?.text;
            if (base) {
                recorded.add('prompt');
                add({ kind: 'prompt', name: 'system prompt', text: base });
            }
        }
        else if (o?.type === 'response_item' && p.type === 'message' && p.role === 'user') {
            for (const block of Array.isArray(p.content) ? p.content : []) {
                const agents = agentsFile(typeof block?.text === 'string' ? block.text : '');
                if (!agents)
                    continue;
                recorded.add('file');
                add({ kind: 'file', name: !agents.dir || agents.dir === meta?.cwd ? 'AGENTS.md' : join(agents.dir, 'AGENTS.md'), text: agents.text });
            }
        }
        else if (o?.type === 'turn_context') {
            model ??= p.model ?? null;
            if (typeof p.user_instructions === 'string') {
                recorded.add('file');
                add({ kind: 'file', name: 'AGENTS.md', text: p.user_instructions });
            }
        }
        else if (o?.type === 'world_state') {
            const state = p.state ?? {};
            if ('agents_md' in state) {
                recorded.add('file');
                if (state.agents_md?.text)
                    add({ kind: 'file', name: 'AGENTS.md', text: state.agents_md.text });
            }
            if (typeof state.host_skills?.body === 'string') {
                recorded.add('skill');
                for (const skill of skills(state.host_skills.body))
                    add(skill);
            }
        }
        else if (p.type === 'token_count' && p.info) {
            return false; // the first request has been answered
        }
        return true;
    });
    pour(path, lines);
    if (!meta || typeof meta.source === 'object' || !recorded.size)
        return null;
    return {
        key: String(meta.id ?? path),
        snapshot: {
            agent: 'codex',
            surface: meta.originator ?? 'unknown',
            mode: {},
            version,
            model,
            time: Date.parse(meta.timestamp),
            session: String(meta.id ?? ''),
            record: path,
            project: meta.cwd ?? '',
            items: [...items.values()],
            recorded: [...recorded],
        },
    };
}
function pour(path, lines) {
    if (path.endsWith('.zst')) {
        // Decompressed piece by piece: often only the start of a file is needed.
        const zstd = new Decompress((chunk) => lines.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)));
        readChunks(path, (chunk, last) => {
            zstd.push(chunk, last);
            return !lines.stopped;
        }, 1 << 16);
    }
    else {
        readChunks(path, (chunk) => lines.push(chunk), 1 << 16);
    }
    lines.end();
}
/** Every record of a session, compressed or not. */
export const codexLines = (path, onLine) => pour(path, new LineSplitter(onLine));
/** Codex sends AGENTS.md as if you had typed it, under a heading of its own. */
export function agentsFile(text) {
    const m = /^\s*# AGENTS\.md instructions(?: for ([^\n]+))?\n+([\s\S]*)$/.exec(text);
    if (!m)
        return null;
    return { dir: m[1]?.trim() ?? '', text: m[2].replace(/^\s*<INSTRUCTIONS>\n?/, '').replace(/\n?<\/INSTRUCTIONS>\s*$/, '').trim() };
}
/** "- name: description (file: r2/name/SKILL.md)", with the folders behind r0, r1, ... listed above. */
export function skills(body) {
    const roots = new Map([...body.matchAll(/^- `(r\d+)` = `([^`]+)`$/gm)].map((m) => [m[1], m[2]]));
    return [...body.matchAll(/^- ([\w.:-]+): (.*)$/gm)].map((m) => {
        const root = roots.get(/\(file: (r\d+)\//.exec(m[2])?.[1] ?? '') ?? '';
        return { kind: 'skill', name: m[1], text: m[2].replace(/ \(file: [^)]*\)\s*$/, ''), who: /[\\/]\.system$/.test(root) ? 'them' : 'you' };
    });
}
