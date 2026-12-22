import { existsSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { parseJson } from '../files.ts';
import { settleOwners, skillOwners } from '../skills.ts';
import { NeedsNewerNode, sqlite, withDatabase } from '../sqlite.ts';
import type { Item, Kind, ReadOptions, ReadResult, Snapshot } from '../types.ts';

/** Tool groups that ship with OpenCode. Any other group comes from an MCP server or a plugin. */
const BUILT_IN = new Set(['opencode', 'automation', 'browser', 'classify', 'generate_image', 'generate_video', 'search']);

export function readOpencode({ home, env, onProgress }: ReadOptions): ReadResult {
  const path = join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'opencode', 'opencode.db');
  const result: ReadResult = { agent: 'opencode', snapshots: [], unreadable: 0 };
  if (!existsSync(path)) return result;
  if (!sqlite()) return { ...result, note: 'needs Node 22.5 or newer' };
  try {
    // The same file holds accounts and credentials: it is never copied, and only these three tables are queried.
    return withDatabase(path, false, (db) => readSessions(db, result, skillOwners(home), onProgress));
  } catch (e) {
    if (e instanceof NeedsNewerNode) return { ...result, note: 'needs Node 22.15 or newer while OpenCode is closed' };
    throw e;
  }
}

type Owner = ReturnType<typeof skillOwners>;

function readSessions(db: DatabaseSync, result: ReadResult, owner: Owner, onProgress: ReadOptions['onProgress']): ReadResult {
  const tables = new Set(db.prepare("select name from sqlite_master where type = 'table'").all().map((r) => String(r.name)));
  if (!['instruction_state', 'instruction_blob', 'session_v2'].every((t) => tables.has(t))) return { ...result, note: 'this OpenCode version does not record instructions' };
  const blobs = new Map<string, any>();
  const blob = db.prepare('select value from instruction_blob where hash = ?');
  const load = (hash: string) => {
    if (!blobs.has(hash)) blobs.set(hash, parseJson(String(blob.get(hash)?.value ?? 'null')));
    return blobs.get(hash);
  };
  const rows = db.prepare(`select i.initial_values as parts, s.version, s.model, s.directory, s.time_created as time
    from instruction_state i join session_v2 s on s.id = i.session_id where s.parent_id is null order by s.time_created`).all();
  rows.forEach((row, i) => {
    const parts = parseJson(String(row.parts));
    if (parts) result.snapshots.push(snapshot(row, parts, load, owner));
    else result.unreadable++;
    onProgress?.(i + 1, rows.length);
  });
  settleOwners(result.snapshots);
  return result;
}

function snapshot(row: Record<string, unknown>, parts: Record<string, string>, load: (hash: string) => any, owner: Owner): Snapshot {
  const project = String(row.directory ?? '');
  const items: Item[] = [];
  const recorded: Kind[] = ['file', 'skill'];
  const servers = new Map<string, string[]>();
  for (const [key, hash] of Object.entries(parts)) {
    const value = load(hash);
    if (value === undefined || value === null) continue;
    if (key === 'core/instructions') {
      for (const f of Array.isArray(value) ? value : []) if (f?.path) items.push({ kind: 'file', name: f.path, text: f.content ?? '' });
    } else if (key === 'core/skill-guidance') {
      for (const s of Array.isArray(value) ? value : []) if (s?.name) items.push({ kind: 'skill', name: s.name, text: s.description ?? '', who: owner(s.name, project) });
    } else if (key === 'core/mcp-guidance') {
      for (const s of Array.isArray(value) ? value : []) if (s?.server) servers.set(s.server, [...(servers.get(s.server) ?? []), s.instructions ?? '']);
    } else if (key === 'core/codemode') {
      recorded.push('tool', 'mcp');
      for (const [path, text] of codeModeTools(value)) {
        const group = path.split('.')[0]!;
        if (BUILT_IN.has(group)) items.push({ kind: 'tool', name: path, text });
        // T3 Code registers itself under a new random suffix in every session.
        else servers.set(group.replace(/-[0-9a-f]{16}$/, ''), [...(servers.get(group) ?? []), path.split('.').slice(1).join('.')]);
      }
    }
    // core/date, core/environment and core/temp-dir describe the session, not the rules.
  }
  for (const [name, tools] of servers) items.push({ kind: 'mcp', name, text: tools.sort().join('\n') });
  const model = parseJson(String(row.model ?? 'null'));
  return {
    agent: 'opencode',
    surface: 'opencode',
    mode: {},
    version: row.version === null ? null : String(row.version),
    model: model?.id ?? null,
    time: Number(row.time),
    project,
    items,
    recorded,
  };
}

/** OpenCode has stored this in two shapes: { namespaces: [{ entries }] }, and since 2.6 { blocks }. */
function codeModeTools(value: any): [path: string, text: string][] {
  const entries = (value.namespaces ?? []).flatMap((n: any) => (n.entries ?? []).map((e: any) => [e.path, e.line]));
  const blocks = (value.blocks ?? []).filter((b: any) => b?._tag === 'tool').map((b: any) => [(b.path ?? []).join('.'), b.text]);
  return [...entries, ...blocks].filter(([path, text]) => typeof path === 'string' && path && typeof text === 'string');
}
