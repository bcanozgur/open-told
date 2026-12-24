import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseJson } from '../files.js';
import { settleOwners, skillOwners } from '../skills.js';
import { NeedsNewerNode, sqlite, withDatabase } from '../sqlite.js';
import { called, CHAT, textOf, traceOf } from '../trace.js';
/** Tool groups that ship with OpenCode. Any other group comes from an MCP server or a plugin. */
const BUILT_IN = new Set(['opencode', 'automation', 'browser', 'classify', 'generate_image', 'generate_video', 'search']);
export function readOpencode({ home, env, onProgress }) {
    const path = join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'opencode', 'opencode.db');
    const result = { agent: 'opencode', snapshots: [], unreadable: 0 };
    if (!existsSync(path))
        return result;
    if (!sqlite())
        return { ...result, note: 'needs Node 22.5 or newer' };
    try {
        // The same file holds accounts and credentials: it is never copied, and only the tables about sessions, instructions and messages are queried.
        return withDatabase(path, false, (db) => readSessions(db, result, skillOwners(home), onProgress));
    }
    catch (e) {
        if (e instanceof NeedsNewerNode)
            return { ...result, note: 'needs Node 22.15 or newer while OpenCode is closed' };
        throw e;
    }
}
/** Everything a session was told, from start to end. */
export function readOpencodeTrace(s, home, env) {
    const trace = traceOf(s);
    const path = join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'opencode', 'opencode.db');
    return withDatabase(path, false, (db) => {
        const columns = (table) => new Set(db.prepare('select name from pragma_table_info(?)').all(table).map((r) => String(r.name)));
        if (!columns('session_message').has('data'))
            return trace;
        const rows = db.prepare('select id, type, time_created as time, data from session_message where session_id = ? order by seq').all(s.session ?? '');
        const later = [];
        let updated = s.time;
        for (const row of rows) {
            const d = parseJson(String(row.data)) ?? {};
            const time = Number(row.time);
            const add = (source, text) => {
                if (typeof text === 'string' && text.trim())
                    later.push({ ...source, text: text.trim(), time, still: true, id: String(row.id) });
            };
            trace.end = Math.max(trace.end, time);
            if (row.type === 'user')
                add(CHAT, d.text);
            else if (row.type === 'synthetic')
                add({ origin: 'seen', who: 'other', name: d.metadata?.source === 'subagent' ? 'another agent' : 'a background task' }, d.text);
            else if (row.type === 'system') {
                updated = time;
                const own = (d.metadata?.instructionSources ?? []).every((k) => k === 'core/date' || k === 'core/codemode');
                add(own ? { origin: 'prompt', who: 'them', name: 'reminder' } : { origin: 'prompt', who: null, name: 'updated instructions' }, d.text);
            }
            else if (row.type === 'compaction' && d.summary) {
                // It keeps the messages from one on.
                const kept = later.findIndex((p) => p.id === d.metadata?.keepID);
                later.forEach((p, i) => (p.still &&= p.origin === 'prompt' || (kept >= 0 && i >= kept)));
                add({ origin: 'summary', who: 'agent', name: 'its own summary' }, d.summary);
            }
            else if (row.type === 'assistant') {
                for (const part of Array.isArray(d.content) ? d.content : []) {
                    if (part?.type !== 'tool')
                        continue;
                    const { input = {}, content, metadata } = part.state ?? {};
                    const source = part.name === 'skill' ? { origin: 'skill', who: String(metadata?.directory ?? '').startsWith('/builtin') ? 'them' : metadata?.directory ? 'you' : null, name: String(input.id ?? metadata?.name ?? 'a skill') }
                        : called(part.name === 'question' ? 'AskUserQuestion' : String(part.name), { ...input, file_path: input.filePath ?? input.path });
                    add(source, textOf(content));
                }
            }
        }
        // Instructions can change halfway: what is there now, and what is gone.
        if (columns('instruction_state').has('current_values')) {
            const state = db.prepare('select current_values as parts from instruction_state where session_id = ?').get(s.session ?? '');
            const parts = parseJson(String(state?.parts ?? 'null'));
            if (parts) {
                const load = (hash) => parseJson(String(db.prepare('select value from instruction_blob where hash = ?').get(hash)?.value ?? 'null'));
                const key = (p) => [p.origin, p.name, p.text].join('\u0000');
                const now = traceOf(snapshot({ version: s.version, model: null, directory: s.project, time: updated, id: s.session }, parts, load, skillOwners(home))).pieces;
                const [had, has] = [new Set(trace.pieces.map(key)), new Set(now.map(key))];
                for (const p of trace.pieces)
                    p.still = has.has(key(p));
                trace.pieces.push(...now.filter((p) => !had.has(key(p))));
            }
        }
        trace.pieces.push(...later.map(({ id: _, ...p }) => p));
        trace.pieces.sort((a, b) => a.time - b.time);
        return { ...trace, whole: true };
    });
}
function readSessions(db, result, owner, onProgress) {
    const tables = new Set(db.prepare("select name from sqlite_master where type = 'table'").all().map((r) => String(r.name)));
    if (!['instruction_state', 'instruction_blob', 'session_v2'].every((t) => tables.has(t)))
        return { ...result, note: 'this OpenCode version does not record instructions' };
    const blobs = new Map();
    const blob = db.prepare('select value from instruction_blob where hash = ?');
    const load = (hash) => {
        if (!blobs.has(hash))
            blobs.set(hash, parseJson(String(blob.get(hash)?.value ?? 'null')));
        return blobs.get(hash);
    };
    const rows = db.prepare(`select i.initial_values as parts, s.id, s.version, s.model, s.directory, s.time_created as time
    from instruction_state i join session_v2 s on s.id = i.session_id where s.parent_id is null order by s.time_created`).all();
    rows.forEach((row, i) => {
        const parts = parseJson(String(row.parts));
        if (parts)
            result.snapshots.push(snapshot(row, parts, load, owner));
        else
            result.unreadable++;
        onProgress?.(i + 1, rows.length);
    });
    settleOwners(result.snapshots);
    return result;
}
function snapshot(row, parts, load, owner) {
    const project = String(row.directory ?? '');
    const items = [];
    const recorded = ['file', 'skill'];
    const servers = new Map();
    for (const [key, hash] of Object.entries(parts)) {
        const value = load(hash);
        if (value === undefined || value === null)
            continue;
        if (key === 'core/instructions') {
            for (const f of Array.isArray(value) ? value : [])
                if (f?.path)
                    items.push({ kind: 'file', name: f.path, text: f.content ?? '' });
        }
        else if (key === 'core/skill-guidance') {
            for (const s of Array.isArray(value) ? value : [])
                if (s?.name)
                    items.push({ kind: 'skill', name: s.name, text: s.description ?? '', who: owner(s.name, project) });
        }
        else if (key === 'core/mcp-guidance') {
            for (const s of Array.isArray(value) ? value : [])
                if (s?.server)
                    servers.set(s.server, [...(servers.get(s.server) ?? []), s.instructions ?? '']);
        }
        else if (key === 'core/codemode') {
            recorded.push('tool', 'mcp');
            for (const [path, text] of codeModeTools(value)) {
                const group = path.split('.')[0];
                if (BUILT_IN.has(group))
                    items.push({ kind: 'tool', name: path, text });
                // T3 Code registers itself under a new random suffix in every session.
                else
                    servers.set(group.replace(/-[0-9a-f]{16}$/, ''), [...(servers.get(group) ?? []), path.split('.').slice(1).join('.')]);
            }
        }
        // core/date, core/environment and core/temp-dir describe the session, not the rules.
    }
    for (const [name, tools] of servers)
        items.push({ kind: 'mcp', name, text: tools.sort().join('\n') });
    const model = parseJson(String(row.model ?? 'null'));
    return {
        agent: 'opencode',
        surface: 'opencode',
        mode: {},
        version: row.version === null ? null : String(row.version),
        model: model?.id ?? null,
        time: Number(row.time),
        session: String(row.id),
        project,
        items,
        recorded,
    };
}
/** OpenCode has stored this in two shapes: { namespaces: [{ entries }] }, and since 2.6 { blocks }. */
function codeModeTools(value) {
    const entries = (value.namespaces ?? []).flatMap((n) => (n.entries ?? []).map((e) => [e.path, e.line]));
    const blocks = (value.blocks ?? []).filter((b) => b?._tag === 'tool').map((b) => [(b.path ?? []).join('.'), b.text]);
    return [...entries, ...blocks].filter(([path, text]) => typeof path === 'string' && path && typeof text === 'string');
}
