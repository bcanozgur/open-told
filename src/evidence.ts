import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { excerpt, matcher } from './search.ts';
import type { Piece, Trace } from './trace.ts';
import type { Kind, Snapshot } from './types.ts';

export interface Since {
  /** The first session that had the line. */
  time: number;
  version: string | null;
  /** How many sessions before that one didn't have it. 0: it is as old as the records. */
  without: number;
}

const KINDS: Partial<Record<Piece['origin'], Kind>> = { prompt: 'prompt', tool: 'tool', file: 'file', skill: 'skill' };

/** Looks up when a line first turned up in the sessions of the same agent and app. */
export function dater(trace: Trace, snapshots: readonly Snapshot[], home = homedir()): (piece: Piece, line: string) => Since | null {
  const sessions = snapshots.filter((s) => s.agent === trace.agent && s.surface === trace.surface).sort((a, b) => a.time - b.time);
  return (piece, line) => {
    const kind = KINDS[piece.origin];
    // A line that holds this project's path was never in another project's prompt.
    if (!kind || !line.trim() || line.includes(home)) return null;
    const known = new Map<string, boolean>();
    const has = (text: string) => {
      let yes = known.get(text);
      if (yes === undefined) known.set(text, (yes = text.includes(line.trim())));
      return yes;
    };
    let without = 0;
    for (const s of sessions) {
      if (!s.recorded.includes(kind)) continue;
      const items = s.items.filter((i) => i.kind === kind && (kind === 'prompt' || i.name === (kind === 'file' ? piece.path : piece.name)));
      if (!items.length) continue;
      if (items.some((i) => has(i.text))) return { time: s.time, version: s.version, without };
      without++;
    }
    return null;
  };
}

/** The line's number in the file as it is on disk now, if it still says so. `near` is where it was in the text that was sent. */
export function lineOnDisk(path: string, line: string, near = 1): number | null {
  const text = readSmall(path);
  if (text === null) return null;
  const all = visible(text).split('\n').flatMap((l, i) => (l.trim() === line.trim() ? [i + 1] : []));
  return all.length ? all.reduce((a, b) => (Math.abs(b - near) < Math.abs(a - near) ? b : a)) : null;
}

export interface Untold {
  path: string;
  line: number;
  text: string;
  /**
   * absent: the session never got this file. newer: it got the file, but without this line.
   * scoped: the file only loads when the agent works with the files it is about.
   * after: the file, or this line in it, may not have been there yet.
   */
  why: 'absent' | 'newer' | 'scoped' | 'after';
}

const readSmall = (path: string): string | null => {
  try {
    return statSync(path).size < 1 << 20 ? readFileSync(path, 'utf8') : null;
  } catch {
    return null;
  }
};

/** The file as an agent gets it: without comments and front matter, but with every line in its place. */
export function visible(text: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, '');
  return text.replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---(?=\n|$)/, blank).replace(/<!--[\s\S]*?-->/g, blank);
}

const RULES = /^(?:CLAUDE|AGENTS|GEMINI)(?:\.local)?\.md$/;
const SKIP = /^(?:node_modules|dist|build|out|target|vendor|venv|\..*)$/;

/** Files that look like instructions for an agent, in a project, above it and in your home folder. */
export function ruleFiles(project: string, home = homedir(), root = join(home, '.claude')): string[] {
  const out = new Set<string>();
  const markdown = (dir: string, only?: RegExp) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    for (const e of entries) if (e.isFile() && (only ? only.test(e.name) : e.name.endsWith('.md'))) out.add(join(dir, e.name));
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  };
  const rules = (dir: string) => {
    for (const d of markdown(dir)) rules(join(dir, d));
  };
  markdown(root, RULES);
  rules(join(root, 'rules'));
  // Never search a home folder or a whole disk.
  if (!project || project === home || dirname(project) === project) return [...out];
  const down = (dir: string, depth: number) => {
    const dirs = markdown(dir, RULES);
    if (dirs.includes('.claude')) {
      markdown(join(dir, '.claude'), RULES);
      rules(join(dir, '.claude', 'rules'));
    }
    if (depth) for (const d of dirs) if (!SKIP.test(d)) down(join(dir, d), depth - 1);
  };
  down(project, 3);
  for (let dir = dirname(project); dir !== dirname(dir) && dir !== home; dir = dirname(dir)) markdown(dir, RULES);
  return [...out];
}

/** Lines in your instruction files that have one of the words and that this session was never told. */
export function untold(trace: Trace, words: readonly string[], home = homedir(), root?: string): Untold[] {
  if (!trace.knowsFiles) return [];
  const tests = words.map((w) => w.trim()).filter(Boolean).map(matcher);
  const out: Untold[] = [];
  const loaded = new Set(trace.pieces.map((p) => p.path));
  // However a line reached it counts as told, also through `cat` or `grep`, which can put a name and a number before it.
  const told = new Set<string>();
  for (const p of trace.pieces) {
    for (const l of p.text.split('\n')) {
      told.add(l.trim());
      if (p.origin === 'seen') told.add(l.replace(/^(?:[^\s:]+:)?\s*\d+[:\t→|]/, '').trim());
    }
  }
  const scoped = (path: string, text: string) => {
    if (/^---\r?\n(?:(?!---)[\s\S])*?^paths:/m.test(text)) return true;
    const folder = dirname(path).replace(/[\\/]\.claude(?:[\\/]rules.*)?$/, '');
    return folder !== trace.project && folder.startsWith(trace.project + sep);
  };
  for (const path of ruleFiles(trace.project, home, root)) {
    const text = readSmall(path);
    if (text === null) continue;
    const { birthtimeMs, mtimeMs } = statSync(path);
    // A copied file keeps its age but is born anew.
    const late = (loaded.has(path) ? mtimeMs : Math.min(birthtimeMs || mtimeMs, mtimeMs)) > trace.end;
    visible(text).split('\n').forEach((raw, i) => {
      const at = Math.min(...tests.map((t) => raw.search(t)).filter((n) => n >= 0));
      const line = raw.trim();
      if (!Number.isFinite(at) || told.has(line)) return;
      out.push({ path, line: i + 1, text: excerpt(line, at), why: late ? 'after' : loaded.has(path) ? 'newer' : scoped(path, text) ? 'scoped' : 'absent' });
    });
  }
  const order: Untold['why'][] = ['absent', 'newer', 'scoped', 'after'];
  return out.sort((a, b) => order.indexOf(a.why) - order.indexOf(b.why));
}
