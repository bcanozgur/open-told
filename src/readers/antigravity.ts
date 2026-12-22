import { closeSync, openSync, readdirSync, readSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { findFiles, parseJson } from '../files.ts';
import { at, number, text, type Value } from '../protobuf.ts';
import { sqlite, withDatabase } from '../sqlite.ts';
import { toolText } from '../text.ts';
import type { Item, Kind, ReadOptions, ReadResult, Snapshot } from '../types.ts';

const SURFACES: Record<string, string> = { antigravity: 'app', 'antigravity-cli': 'cli', 'antigravity-ide': 'ide' };

/** Sections that describe the session or belong to you, not to the vendor's rules. */
const NOT_RULES = new Set(['user_information', 'skills', 'user_rules', 'mcp_servers']);

/**
 * Antigravity keeps one database per conversation. Each `gen_metadata` row is one model call, a
 * protobuf without a published schema. Only the newest row keeps the full prompt. Fields used:
 *   1.1  system prompt        1.8  tools: 1 name, 2 description, 3 JSON schema
 *   1.19 model
 * and field 1.1 of `steps.metadata` is that step's time in seconds.
 */
export function readAntigravity({ home, onProgress }: ReadOptions): ReadResult {
  const result: ReadResult = { agent: 'antigravity', snapshots: [], unreadable: 0 };
  const files = Object.keys(SURFACES).flatMap((d) => findFiles(join(home, '.gemini', d, 'conversations'), /\.db$/));
  if (!files.length) return result;
  if (!sqlite()) return { ...result, note: 'needs Node 22.5 or newer' };
  const versions = cliVersions(join(home, '.gemini', 'antigravity-cli', 'log'));
  files.forEach((file, i) => {
    try {
      const snap = readConversation(file.path, versions);
      if (snap) result.snapshots.push(snap);
    } catch {
      result.unreadable++;
    }
    onProgress?.(i + 1, files.length);
  });
  return result;
}

function readConversation(path: string, versions: [number, string][]): Snapshot | null {
  const { call, step } = withDatabase(path, true, (db) => ({
    call: db.prepare('select data from gen_metadata order by idx desc limit 1').get()?.data as Uint8Array | undefined,
    step: db.prepare('select metadata from steps where metadata is not null order by idx desc limit 1').get()?.metadata as Uint8Array | undefined,
  }));
  if (!call || !step) return null;
  return parseCall(Buffer.from(call), Buffer.from(step), path, versions);
}

function parseCall(call: Buffer, step: Buffer, path: string, versions: [number, string][]): Snapshot | null {
  const prompt = text(at(call, 1, 1)[0]);
  const seconds = number(at(step, 1, 1)[0]);
  if (!prompt || seconds === null) return null;

  const items: Item[] = [];
  const recorded: Kind[] = ['prompt', 'tool', 'file', 'skill'];
  const sections = new Map<string, string>();
  const rest = prompt.replace(/^<([a-z_]+)>\n?([\s\S]*?)^<\/\1>/gm, (_, name: string, body: string) => {
    sections.set(name, body);
    return '';
  });
  // Subagents get a short prompt of their own, without these sections.
  if (!sections.has('identity') || !sections.has('skills')) return null;
  if (rest.trim()) items.push({ kind: 'prompt', name: 'system prompt', text: rest });
  for (const [name, body] of sections) if (!NOT_RULES.has(name)) items.push({ kind: 'prompt', name, text: body });
  const rules = sections.get('user_rules');
  if (rules) items.push({ kind: 'file', name: 'user rules', text: rules });
  for (const m of sections.get('skills')!.matchAll(/^- ([\w.:-]+) \(([^)]*SKILL\.md)\): (.*)$/gm)) {
    items.push({ kind: 'skill', name: m[1]!, text: m[3]!, who: /[\\/]builtin[\\/]/.test(m[2]!) ? 'them' : 'you' });
  }
  for (const tool of at(call, 1, 8)) {
    const field = (n: number): Value | undefined => (typeof tool === 'number' ? undefined : at(tool, n)[0]);
    const name = text(field(1));
    if (name) items.push({ kind: 'tool', name, text: toolText(text(field(2)), parseJson(text(field(3)))) });
  }

  const time = seconds * 1000;
  const surface = SURFACES[basename(dirname(dirname(path)))] ?? 'app';
  return {
    agent: 'antigravity',
    surface,
    // The sandbox setting adds a section to the prompt. The tools are the same either way, but for run_command.
    mode: { prompt: sections.has('terminal_sandbox') ? 'sandbox' : '' },
    version: surface === 'cli' ? versionAt(versions, time) : null,
    model: text(at(call, 1, 19)[0]) || null,
    time,
    project: '',
    items,
    recorded,
  };
}

/** The conversation doesn't say which version it ran on, but every CLI start logs it. */
function cliVersions(dir: string): [number, string][] {
  const out: [number, string][] = [];
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => /^cli-\d{8}_\d{6}\.log$/.test(n));
  } catch {
    return out;
  }
  const buf = Buffer.alloc(4096);
  for (const name of names.sort()) {
    const m = /^cli-(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)/.exec(name)!;
    const time = new Date(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!).getTime();
    try {
      const fd = openSync(join(dir, name), 'r');
      const n = readSync(fd, buf, 0, buf.length, 0);
      closeSync(fd);
      const version = /Language server version: (\d+\.\d+\.\d+)/.exec(buf.toString('utf8', 0, n))?.[1];
      if (version) out.push([time, version]);
    } catch {
      // a log can be rotated away while we read
    }
  }
  return out;
}

function versionAt(versions: [number, string][], time: number): string | null {
  let found: string | null = null;
  for (const [start, version] of versions) {
    if (start > time) break;
    found = version;
  }
  return found;
}
