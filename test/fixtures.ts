import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Item, Kind, Snapshot } from '../src/types.ts';

export const HOUR = 3_600_000;
export const START = Date.parse('2026-11-01T09:00:00Z');

/** An empty home folder that goes away with the test. */
export function tempHome(t: TestContext): string {
  const home = mkdtempSync(join(tmpdir(), 'open-told-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

export function put(path: string, content: string | Buffer): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

/** Every file with its size and time, to prove that reading left no trace. */
export function listing(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const path = join(e.parentPath, e.name);
      const s = statSync(path);
      return `${path} ${s.size} ${s.mtimeMs}`;
    })
    .sort();
}

const jsonl = (records: unknown[]) => records.map((r) => JSON.stringify(r)).join('\n') + '\n';

// ---------------------------------------------------------------- Claude Code

export interface ClaudeSession {
  id: string;
  time: number;
  version?: string;
  model?: string;
  prompt: string;
  tools?: { name: string; description: string; input_schema?: unknown }[];
  files?: { path: string; type?: string; content: string }[];
  skills?: Record<string, string>;
  /** Names of connected MCP servers, as code mode words them. */
  servers?: string[];
}

export function claudeSession(home: string, s: ClaudeSession): string {
  const base = { entrypoint: 'cli', cwd: join(home, 'project'), version: s.version ?? '2.1.300', timestamp: new Date(s.time).toISOString() };
  const skills = Object.entries(s.skills ?? {});
  return put(
    join(home, '.claude', 'projects', 'p', s.id + '.jsonl'),
    jsonl([
      { ...base, type: 'user', message: { content: 'a message that must never show up' } },
      ...(s.files ? [{ ...base, type: 'attachment', attachment: { type: 'instructions', files: s.files } }] : []),
      ...(skills.length ? [{ ...base, type: 'attachment', attachment: { type: 'skill_listing', names: skills.map(([n]) => n), content: skills.map(([n, d]) => `- ${n}: ${d}`).join('\n') } }] : []),
      ...(s.servers ? [{ ...base, type: 'attachment', attachment: { type: 'repl_mcp_servers', content: `MCP tools: connected servers are ${s.servers.map((n) => `"${n}"`).join(', ')}. Find a tool with \`searchTools\`, not "by hand".` } }] : []),
      { ...base, type: 'api-request-shape', shapeHash: 'h', shape: { system: [{ text: 'x-anthropic-billing-header: build ' + s.id }, { text: s.prompt }], tools: s.tools ?? [] } },
      { ...base, type: 'api-request', querySource: 'repl_main_thread', shapeHash: 'h', params: { model: s.model ?? 'model-a' } },
    ]),
  );
}

// ---------------------------------------------------------------- Codex

export function codexSession(home: string, s: { id: string; time: number; prompt: string; agentsMd?: string; source?: unknown; packed?: boolean; skillsBody?: string }): string {
  const text = jsonl([
    { type: 'session_meta', payload: { id: s.id, timestamp: new Date(s.time).toISOString(), cwd: '/work', originator: 'codex-tui', cli_version: '0.150.0', source: s.source ?? 'cli', base_instructions: { text: s.prompt } } },
    { type: 'turn_context', payload: { model: 'model-b' } },
    { type: 'world_state', payload: { state: { agents_md: s.agentsMd ? { text: s.agentsMd } : null, host_skills: { body: s.skillsBody ?? '' } } } },
    { type: 'event_msg', payload: { type: 'token_count', info: { total: 1 } } },
    { type: 'world_state', payload: { state: { host_skills: { body: '- late: after the first answer' } } } },
  ]);
  return put(join(home, '.codex', 'sessions', '2026', s.id + (s.packed ? '.jsonl.zst' : '.jsonl')), s.packed ? zstd(Buffer.from(text)) : text);
}

/** A valid zstd stream of uncompressed blocks. Node 22.12 can't write a real one. */
function zstd(data: Buffer): Buffer {
  const out: Buffer[] = [Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x58])];
  const size = 1000;
  for (let i = 0; i < data.length; i += size) {
    const block = data.subarray(i, i + size);
    const header = (block.length << 3) | (i + size >= data.length ? 1 : 0);
    out.push(Buffer.from([header & 255, (header >> 8) & 255, (header >> 16) & 255]), block);
  }
  return Buffer.concat(out);
}

// ---------------------------------------------------------------- Antigravity

function varint(n: number): Buffer {
  const out: number[] = [];
  while (n >= 128) {
    out.push((n % 128) + 128);
    n = Math.floor(n / 128);
  }
  return Buffer.from([...out, n]);
}

export function pb(field: number, value: number | string | Buffer): Buffer {
  if (typeof value === 'number') return Buffer.concat([varint(field * 8), varint(value)]);
  const bytes = Buffer.from(value as string);
  return Buffer.concat([varint(field * 8 + 2), varint(bytes.length), bytes]);
}

export function antigravityConversation(home: string, s: { id: string; time: number; prompt: string; tools?: [name: string, description: string, schema: unknown][] }): string {
  const path = join(home, '.gemini', 'antigravity-cli', 'conversations', s.id + '.db');
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('pragma journal_mode = wal; create table gen_metadata (idx integer, data blob); create table steps (idx integer, metadata blob)');
  const tools = (s.tools ?? []).map(([name, description, schema]) => pb(8, Buffer.concat([pb(1, name), pb(2, description), pb(3, JSON.stringify(schema))])));
  const row = db.prepare('insert into gen_metadata values (?, ?)');
  row.run(0, pb(1, pb(19, 'model-c'))); // older rows have lost their prompt
  row.run(1, pb(1, Buffer.concat([pb(1, s.prompt), ...tools, pb(19, 'model-c')])));
  db.prepare('insert into steps values (?, ?)').run(0, pb(1, pb(1, Math.floor(s.time / 1000))));
  db.close();
  return path;
}

// ---------------------------------------------------------------- OpenCode

export function opencodeDatabase(home: string, sessions: { id: string; parent?: string; time: number; version: string; parts: Record<string, unknown> }[]): DatabaseSync {
  const path = join(home, '.local', 'share', 'opencode', 'opencode.db');
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`pragma journal_mode = wal;
    create table instruction_blob (hash text, value text);
    create table instruction_state (session_id text, initial_values text);
    create table session_v2 (id text, parent_id text, version text, model text, directory text, time_created integer)`);
  for (const s of sessions) {
    const hashes = Object.entries(s.parts).map(([key, value]) => {
      const hash = `${s.id}:${key}`;
      db.prepare('insert into instruction_blob values (?, ?)').run(hash, JSON.stringify(value));
      return [key, hash];
    });
    db.prepare('insert into instruction_state values (?, ?)').run(s.id, JSON.stringify(Object.fromEntries(hashes)));
    db.prepare('insert into session_v2 values (?, ?, ?, ?, ?, ?)').run(s.id, s.parent ?? null, s.version, JSON.stringify({ id: 'model-d' }), '/work', s.time);
  }
  return db;
}

// ---------------------------------------------------------------- snapshots without files

export function snapshot(hour: number, items: Item[], more: Partial<Snapshot> = {}): Snapshot {
  const recorded: Kind[] = ['prompt', 'tool', 'file', 'skill', 'mcp'];
  return { agent: 'claude-code', surface: 'cli', mode: {}, version: '1.0.0', model: 'model-a', time: START + hour * HOUR, project: '/home/me/project', items, recorded, ...more };
}

export const prompt = (...lines: string[]): Item => ({ kind: 'prompt', name: 'system prompt', text: ['Always be careful.', ...lines].join('\n') });
