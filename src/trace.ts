import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { parseJson, readLines } from './files.ts';
import { isMain } from './readers/claude.ts';
import { skillOwners } from './skills.ts';
import { printable, toolText } from './text.ts';
import type { Agent, Snapshot, Who } from './types.ts';

/**
 * Where a piece of text came from.
 *
 * prompt: the vendor's system prompt and reminders   tool: a built-in tool definition
 * file:   CLAUDE.md and the files it imports         skill: a skill's description or its body
 * mcp:    an MCP server's instructions and tools     hook: what a hook added
 * chat:   what you typed                             seen: a file, page or output it read
 * summary: the agent's own summary of earlier talk   memory: notes the agent wrote for itself
 */
export type Origin = 'prompt' | 'tool' | 'file' | 'skill' | 'mcp' | 'hook' | 'chat' | 'seen' | 'summary' | 'memory';

/** 'other' is neither you nor the vendor: a web page, a tool's output, the author of an MCP server. */
export type Speaker = Who | 'other' | 'agent';

export interface Piece {
  origin: Origin;
  /** Null when the record doesn't say. */
  who: Speaker | null;
  name: string;
  text: string;
  /** When the agent first got it, in epoch milliseconds. */
  time: number;
  /** False when a summary has replaced it since. */
  still: boolean;
  /** The file it came from. */
  path?: string;
}

/** Everything one session was told, in the order it arrived. */
export interface Trace {
  agent: Agent;
  session: string;
  project: string;
  surface: string;
  version: string | null;
  model: string | null;
  start: number;
  /** When the agent last got something. */
  end: number;
  /** False when only the text from before the first message is known. */
  whole: boolean;
  /** False when the record doesn't say which instruction files were loaded. */
  knowsFiles: boolean;
  pieces: Piece[];
}

export interface TraceOptions {
  home?: string;
  env?: Record<string, string | undefined>;
  /** Leave out the last message and all that followed: it is the question, not a cause. */
  beforeLastMessage?: boolean;
}

export const claudeRoot = (home: string, env: Record<string, string | undefined>) => env.CLAUDE_CONFIG_DIR || join(home, '.claude');

/** The record of a Claude Code session. Without an id, the newest one that ran in `cwd`, or anywhere if that is null. */
export function findSession(id: string | undefined, cwd: string | null, { home = homedir(), env = process.env }: TraceOptions = {}): string | null {
  const root = join(claudeRoot(home, env), 'projects');
  if (!existsSync(root)) return null;
  if (id !== undefined) {
    if (!/^[\w-]+$/.test(id)) return null;
    for (const dir of readdirSync(root)) {
      const path = join(root, dir, id + '.jsonl');
      if (existsSync(path)) return path;
    }
    return null;
  }
  const dirs = cwd === null ? readdirSync(root) : [cwd.replace(/[^a-zA-Z0-9]/g, '-')];
  const files = dirs.flatMap((d) => {
    try {
      return readdirSync(join(root, d)).filter((f) => f.endsWith('.jsonl') && !f.startsWith('agent-')).map((f) => join(root, d, f));
    } catch {
      return []; // not a folder, or no session there yet
    }
  });
  return files.map((path) => ({ path, time: statSync(path).mtimeMs })).sort((a, b) => b.time - a.time)[0]?.path ?? null;
}

export type Source = Pick<Piece, 'origin' | 'who' | 'name' | 'path'>;

export const CHAT: Source = { origin: 'chat', who: 'you', name: 'your message' };
const APP: Source = { origin: 'prompt', who: 'them', name: 'reminder' };

/** A text whose source the record names, so it can be recognized inside a message. */
interface Label {
  text: string;
  /** What to show instead, when the app put a heading before it. */
  as?: string;
  source: Source;
}

/** Texts shorter than this could turn up in a sentence by chance. They only count as whole lines, and tiny ones as a whole block. */
const DISTINCT = 40;
const TINY = 12;
/** Stands where a known text was cut out. */
const TAKEN = '\u0000';

/** Cuts the known texts out of a block. What is left belongs to `rest`. */
export function carve(block: string, labels: readonly Label[], rest: Source): (Source & { text: string })[] {
  const whole = labels.find((l) => l.text === block.trim());
  if (whole) return [{ ...whole.source, text: whole.as ?? whole.text }];
  const out: (Source & { text: string })[] = [];
  let left = block;
  for (const l of labels) {
    if (l.text.length < TINY || !left.includes(l.text)) continue;
    const parts = l.text.length < DISTINCT ? `\n${left}\n`.split(`\n${l.text}\n`) : left.split(l.text);
    if (parts.length < 2) continue;
    out.push({ ...l.source, text: l.as ?? l.text });
    left = parts.join(`\n${TAKEN}\n`);
  }
  // Only where it wraps a text. Inside a sentence it is a word that belongs there.
  left = left.replace(/^[ \t]*<\/?system-reminder[^>\n]*>|<\/system-reminder>[ \t]*$/gm, '');
  // "Contents of /path (description):" announces a file. If its text wasn't recognized, it was sent
  // in another form than recorded. It is still the file's, not the vendor's.
  left = left.replace(/^Contents of (.+?)(?: \(([^()\n]*)\))?:\n([\s\S]*?)(?=^Contents of .+:$|^\s*IMPORTANT: this context|(?![\s\S]))/gm, (_, path: string, about: string | undefined, text: string) => {
    if (text.includes(TAKEN)) return text;
    const own = /auto-memory/.test(about ?? '');
    if (text.trim()) out.push({ origin: own ? 'memory' : 'file', who: own ? 'agent' : 'you', name: basename(path), path, text: text.trim() });
    return '';
  });
  left = left.replaceAll(TAKEN, '');
  left = left.replace(/^([\w.]+(?::[\w.]+)?) hook success: (.*)$/gm, (_, name: string, text: string) => {
    if (text.trim()) out.push({ origin: 'hook', who: null, name: `${name} hook`, text: text.trim() });
    return '';
  });
  // What a hook said was cut out above; this only announced it.
  left = left.replace(/^[\w.]+(?::[\w.]+)? hook additional context:[ \t]*(?=\n?\s*$)/, '').trim();
  if (/\p{L}{2}/u.test(left)) out.push(byOpening(left) ?? { ...rest, text: left });
  return out;
}

/**
 * The agent's app also passes on what others said, without a record that names them. How such a text
 * opens gives it away. Blaming the vendor for these would be wrong.
 */
const OPENINGS: [RegExp, Source][] = [
  [/^(?:Called the \w+ tool|Result of calling the|Note: (?:the file )?["/~\\]|Note: [A-Z]:\\|Note: was read|\[Image: |<new-diagnostics>|The following new diagnostic)/, { origin: 'seen', who: 'other', name: 'a file it was shown' }],
  [/^(?:\[SYSTEM NOTIFICATION|\[SCHEDULED TASK|<task-notification|Background (?:agent|shell) |Task \S+ \(type)/, { origin: 'seen', who: 'other', name: 'a background task' }],
  [/^Another (?:Claude|agent)\b.*\b(?:message|sent)\b/, { origin: 'seen', who: 'other', name: 'another agent' }],
  [/^[\w.]+(?::[\w.]+)? hook additional context:?/, { origin: 'hook', who: null, name: 'a hook' }],
  [/^Tool loaded\.$/, APP],
  [/^Auto-memory is shown/, { origin: 'memory', who: 'agent', name: 'its memory' }],
  [/^Instruction files were re-read/, { origin: 'file', who: 'you', name: 'instruction files, read again' }],
  [/^The following skills were invoked/, { origin: 'skill', who: null, name: 'a skill' }],
];

/** What stands where your message would, though another session or a program wrote it. */
function notTyped(text: string): Source | null {
  if (/^\s*(?:<(?:[\w-]+-event|cross-session-message)\b|(?:Background|Task) \(from the session)/.test(text)) return { origin: 'seen', who: 'other', name: 'another session' };
  return /^\s*\[SYSTEM\]/.test(text) ? { origin: 'seen', who: 'other', name: 'a program' } : null;
}

function byOpening(text: string): (Source & { text: string }) | null {
  // A message you typed while it was working comes wrapped in a sentence of the app.
  const wrapped = /^The user sent a new message while you were working:\s*([\s\S]*)$/.exec(text)?.[1];
  if (wrapped !== undefined) {
    const own = wrapped.split(/^\s*(?:IMPORTANT:|This is how Claude Code)/m)[0]!.trim();
    return own ? { ...(notTyped(own) ?? CHAT), text: own } : { ...APP, text };
  }
  // A skill that was called names its folder.
  const folder = /^Base directory for this skill: ([^\n]+)/.exec(text)?.[1]?.trim();
  if (folder) {
    const who = /[\\/]bundled-skills[\\/]/.test(folder) ? 'them' : /[\\/]plugins[\\/]/.test(folder) ? 'other' : /[\\/]\.(?:claude|agents)[\\/]skills[\\/](?!synced)/.test(folder) ? 'you' : null;
    return { origin: 'skill', who, name: folder.split(/[\\/]/).filter(Boolean).at(-1) ?? 'a skill', text };
  }
  const source = OPENINGS.find(([opening]) => opening.test(text))?.[1];
  return source ? { ...source, text } : null;
}

export const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((b) => (typeof b === 'string' ? b : typeof b?.text === 'string' ? b.text : '')).filter(Boolean).join('\n') : '';

export const oneLine = (s: unknown, most = 90) => {
  const line = printable(String(s ?? '')).replace(/\s+/g, ' ').trim();
  return line.length > most ? line.slice(0, most - 1) + '…' : line;
};

/** What a tool call looked at, in a few words. */
export function called(name: string, input: any): Source {
  // What you picked or typed when it asked.
  if (name === 'AskUserQuestion' || name === 'request_user_input') return { ...CHAT, name: 'your answer' };
  const path = input?.file_path ?? input?.notebook_path;
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  const what = path ?? input?.url ?? input?.command ?? input?.query ?? input?.pattern ?? input?.description ?? '';
  return { origin: 'seen', who: 'other', name: mcp ? `${mcp[1]}: ${mcp[2]}` : oneLine(what ? `${name} ${what}` : name), ...(typeof path === 'string' ? { path } : {}) };
}

/** open-told's own answers quote what it found. Finding them again would prove nothing. */
const isOwnCall = (input: any) => /(?:open-told|cli\.[jt]s)["']?\s+(?:-\S+\s+)*why\b/.test(String(input?.command ?? input?.code ?? ''));
/** Hooks of the desktop app, in versions that don't record whose a hook is. */
const DESKTOP = /^(?:<desktop-app-activity|No preview server is running|(?:## )?The user (?:forked|started) this|Also still to do in this|You are operating in a git worktree|## You are a session)/;

type HookOwner = (kinds: unknown, text: string, command?: unknown) => Speaker | null;

/** Older versions don't record whose a hook is. Your settings and the list of plugins often tell. */
function hookOwners(root: string, project: string): HookOwner {
  const read = (path: string) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return '';
    }
  };
  const settings = [join(root, 'settings.json'), ...['settings.json', 'settings.local.json'].map((f) => join(project, '.claude', f))].map(read).join('\n');
  const plugins = Object.keys(parseJson(read(join(root, 'plugins', 'installed_plugins.json')))?.plugins ?? {}).map((id) => id.split('@')[0]!).filter((name) => name.length > 5);
  return (kinds, text, command) => {
    const kind = Array.isArray(kinds) ? kinds.join(' ') : '';
    if (/Desktop|@builtin/.test(kind) || DESKTOP.test(text)) return 'them';
    if (kind) return /Plugin/.test(kind) ? 'other' : /Settings/.test(kind) ? 'you' : null;
    if (typeof command === 'string' && command && settings.includes(JSON.stringify(command))) return 'you';
    return plugins.some((name) => text.includes(name)) ? 'other' : null;
  };
}

const isOwnSkill = (name: string) => /^(open-told:)?told$/.test(name);

/**
 * Reads one Claude Code session from start to end.
 *
 * The record holds the requests as they were sent, which proves what the agent was told. It doesn't
 * say where each text in them came from. Other records do: which files were loaded, which skill was
 * called, what was typed. So the requests give the text and the other records give the source.
 */
export function readTrace(path: string, { home = homedir(), env = process.env, beforeLastMessage = false }: TraceOptions = {}): Trace | null {
  const records: any[] = [];
  readLines(path, (line) => {
    const o = parseJson(line);
    if (o && typeof o === 'object' && !o.isSidechain) records.push(o);
    return true;
  });

  const root = claudeRoot(home, env);
  const maker = skillOwners(home, root);
  // You installed a plugin, but its author wrote the skill.
  const owner = (name: string, dir: string): Speaker | undefined => (name.includes(':') && !name.startsWith('anthropic-skills:') ? 'other' : maker(name, dir));
  const requests = records.filter((o) => o.type === 'api-request' && isMain(o.querySource));
  const first = requests[0];
  if (!first) return null;
  const find = (key: string) => records.find((o) => o[key])?.[key];
  // The folder is named after where the session started. It can move on from there.
  const folder = basename(dirname(path));
  const project: string = records.find((o) => typeof o.cwd === 'string' && o.cwd.replace(/[^a-zA-Z0-9]/g, '-') === folder)?.cwd ?? find('cwd') ?? '';
  const start = Date.parse(first.timestamp);

  const hookOwner = hookOwners(root, project);

  // ---- what the record says about sources
  const labels = new Map<string, Label>();
  const label = (text: unknown, source: Source, heading = '') => {
    const t = typeof text === 'string' ? text.trim() : '';
    if (t && !labels.has(heading + t)) labels.set(heading + t, { text: heading + t, source, ...(heading ? { as: t } : {}) });
  };
  const calls = new Map<string, { source: Source; own: boolean; skill?: string }>();
  const results: { time: number; source: Source; text: string }[] = [];
  /** What the transcript shows as sent. The requests don't repeat most messages after the first. */
  const messages: { time: number; source: Source; text: string }[] = [];
  const message = (text: string, time: number, source: Source) => {
    label(text, source);
    if (text.trim()) messages.push({ time, source, text: text.trim() });
  };
  let [knowsFiles, lastMessage, lastSummary] = [false, 0, 0];

  /** The app can put notes of its own in front of what you typed. */
  const typed = (text: string, time: number) => {
    const notes: string[] = [];
    const rest = text.replace(/^\s*(?:<system-reminder>[\s\S]*?<\/system-reminder>\s*)+/, (all) => (notes.push(all), ''));
    for (const n of notes) for (const m of n.matchAll(/<system-reminder>([\s\S]*?)<\/system-reminder>/g)) message(m[1]!.trim(), time, APP);
    if (!rest.trim()) return;
    const other = notTyped(rest);
    message(rest, time, other ?? CHAT);
    if (!other) lastMessage = Math.max(lastMessage, time);
  };

  const file = (f: any) => {
    if (typeof f?.path !== 'string') return;
    const own = f.type === 'AutoMem';
    label(f.content, { origin: own ? 'memory' : 'file', who: own ? 'agent' : 'you', name: basename(f.path), path: f.path });
  };
  for (const o of records) {
    const time = Date.parse(o.timestamp) || 0;
    const a = o.attachment;
    if (a?.type === 'instructions') {
      knowsFiles = true;
      for (const f of a.files ?? []) file(f);
    } else if (a?.type === 'nested_memory') file({ ...a.content, path: a.path ?? a.content?.path });
    else if (a?.type === 'mcp_instructions_delta') (a.addedBlocks ?? []).forEach((text: unknown, i: number) => label(text, { origin: 'mcp', who: 'other', name: String(a.addedNames?.[i] ?? 'MCP server') }));
    else if (a?.type === 'repl_mcp_servers') label(a.content, { origin: 'prompt', who: 'them', name: 'reminder' });
    else if (a?.type === 'skill_listing') {
      const names = new Set<string>(a.names ?? []);
      const entries: { name: string; text: string }[] = [];
      for (const text of String(a.content ?? '').split(/\n(?=- )/)) {
        const name = /^- (\S+?):?(?=\s|$)/.exec(text)?.[1] ?? '';
        // A description can have a list of its own.
        if (names.has(name) || !entries.length) entries.push({ name, text });
        else entries.at(-1)!.text += '\n' + text;
      }
      for (const { name, text } of entries) if (name) label(text, { origin: 'skill', who: owner(name, project) ?? null, name });
    } else if (a?.type === 'agent_listing_delta') {
      (a.addedLines ?? []).forEach((text: unknown, i: number) => {
        const name = String(a.addedTypes?.[i] ?? 'agent');
        const theirs = [...(a.builtInTypes ?? []), ...(a.builtInPluginTypes ?? [])].includes(name);
        label(text, theirs ? { origin: 'prompt', who: 'them', name: `${name} agent` } : { origin: 'skill', who: 'you', name: `${name} agent` });
      });
    } else if (a?.type === 'hook_additional_context') for (const text of [a.content].flat()) {
      const source: Source = { origin: 'hook', who: hookOwner(a.hookKinds, String(text)), name: `${a.hookName ?? a.hookEvent} hook` };
      label(text, source);
      for (const name of new Set([a.hookName, a.hookEvent])) if (name) label(text, source, `${name} hook additional context: `);
    }
    else if (a?.type === 'hook_success' && typeof a.content === 'string' && a.content.trim()) label(a.content, { origin: 'hook', who: hookOwner(a.hookKinds, a.content, a.command), name: `${a.hookName} hook` }, `${a.hookName} hook success: `);
    else if (a?.type === 'invoked_skills') for (const s of a.skills ?? []) label(s?.content, { origin: 'skill', who: owner(String(s?.name), project) ?? null, name: String(s?.name) });
    else if (a?.type === 'file' && typeof a.content?.file?.content === 'string') results.push({ time, source: { origin: 'seen', who: 'other', name: `@${basename(a.filename ?? '')}`, path: a.filename }, text: a.content.file.content });
    else if (a?.type === 'edited_text_file') label(a.snippet, { origin: 'seen', who: 'other', name: `edited ${basename(a.filename ?? '')}`, path: a.filename });
    else if (a?.type === 'queued_command' && a.origin?.kind === 'human') {
      typed(textOf(a.prompt), time);
      lastMessage = Math.max(lastMessage, time);
    }

    if (o.type === 'assistant') {
      for (const b of Array.isArray(o.message?.content) ? o.message.content : []) if (b?.type === 'tool_use') calls.set(b.id, { source: called(String(b.name), b.input), own: isOwnCall(b.input), ...(b.name === 'Skill' ? { skill: String(b.input?.skill ?? '') } : {}) });
    }
    if (o.type !== 'user') continue;
    const blocks: any[] = typeof o.message?.content === 'string' ? [{ type: 'text', text: o.message.content }] : (o.message?.content ?? []);
    for (const b of blocks) {
      if (b?.type === 'tool_result') {
        const call = calls.get(b.tool_use_id);
        const text = textOf(b.content);
        if (text.trim() && !call?.own) results.push({ time, source: call?.source ?? { origin: 'seen', who: 'other', name: 'a tool' }, text: text.trim() });
      } else if (b?.type === 'text' && typeof b.text === 'string') {
        const kind = o.origin?.kind;
        if (o.isCompactSummary) {
          lastSummary = time;
          label(b.text, { origin: 'summary', who: 'agent', name: 'its own summary' });
        } else if (o.isMeta) {
          const name = o.invokedSkill?.name ?? calls.get(o.sourceToolUseID)?.skill;
          if (/^Tool loaded\.?$/.test(b.text.trim()) || o.usageLimitNote) label(b.text, APP);
          else if (name) message(b.text, time, { origin: 'skill', who: owner(String(name), project) ?? null, name: String(name) });
        } else if (/^\[Request interrupted by user/.test(b.text)) label(b.text, APP);
        else if (kind !== 'human' && (/^(?:host_synthetic|auto_continuation|scheduled)$/.test(o.turnOrigin ?? '') || (!kind && /^(?:Background|Task) \(from the session/.test(b.text)))) {
          message(b.text, time, { origin: 'seen', who: 'other', name: /from the session/.test(b.text) ? 'another session' : 'the app, on its own' });
        } else if (kind === 'human' || (!kind && !/^\s*<(?:local-command|task-notification|[\w-]+-event)\b/.test(b.text))) {
          // A command of the app itself, such as /model, is not always passed on.
          if (/^\s*<command-name>/.test(b.text)) {
            label(b.text, CHAT);
            lastMessage = Math.max(lastMessage, time);
          } else typed(b.text, time);
        } else if (kind) message(b.text, time, { origin: 'seen', who: 'other', name: kind === 'peer' ? 'another agent' : kind === 'plugin' ? `plugin ${o.origin.name}` : 'a background task' });
      }
    }
  }
  const known = [...labels.values()].sort((x, y) => y.text.length - x.text.length);

  // ---- what was sent
  const pieces = new Map<string, Piece>();
  const add = (piece: Source & { text: string }, time: number, still: boolean) => {
    if (piece.origin === 'skill' && isOwnSkill(piece.name)) return;
    // The setup was there before the question. Everything else counts only if it came earlier.
    const setup = ['prompt', 'tool', 'file', 'mcp', 'hook', 'memory'].includes(piece.origin);
    if (beforeLastMessage && lastMessage && !setup && time >= lastMessage) return;
    const key = [piece.origin, piece.name, piece.path, piece.text].join('\u0000');
    const had = pieces.get(key);
    if (had) had.still ||= still;
    else pieces.set(key, { ...piece, time, still });
  };

  const shapes = new Map(records.filter((o) => o.type === 'api-request-shape').map((o) => [o.shapeHash, o.shape]));
  const newest = requests.at(-1);
  // Prompt and tools can change halfway. The last request has them as they are now. Of the ones
  // before, only the lines that are gone since are worth keeping.
  const setups = new Map<string, number>();
  for (const r of requests) if (!setups.has(r.shapeHash)) setups.set(r.shapeHash, Date.parse(r.timestamp));
  const current = new Map<string, { piece: Piece; lines: Set<string> }>();
  const order = [newest.shapeHash, ...[...setups.keys()].filter((h) => h !== newest.shapeHash)];
  for (const hash of order) {
    const shape = shapes.get(hash);
    if (!shape) continue;
    const time = setups.get(hash)!;
    const put = (p: Source & { text: string }) => {
      const key = [p.origin, p.name, p.path].join('\u0000');
      const had = current.get(key);
      if (!had) {
        const piece: Piece = { ...p, time, still: hash === newest.shapeHash };
        current.set(key, { piece, lines: new Set(p.text.split('\n').map((l) => l.trim())) });
        pieces.set(key + '\u0000' + p.text, piece);
        return;
      }
      had.piece.time = Math.min(had.piece.time, time);
      const gone = p.text.split('\n').filter((l) => l.trim() && !had.lines.has(l.trim()));
      for (const l of gone) had.lines.add(l.trim());
      if (gone.length) add({ ...p, text: gone.join('\n') }, time, false);
    };
    const system = textOf(shape.system).replace(/^x-anthropic-billing-header:.*$/m, '');
    for (const p of carve(system, known, { origin: 'prompt', who: 'them', name: 'system prompt' })) put(p);
    for (const t of shape.tools ?? []) {
      if (typeof t?.name !== 'string') continue;
      const server = /^mcp__(.+?)__/.exec(t.name)?.[1];
      if (!t.description) continue; // announced by name only; the text comes when the tool is loaded
      put({ origin: server ? 'mcp' : 'tool', who: server ? 'other' : 'them', name: server ? t.name.replace(/^mcp__(.+?)__/, '$1: ') : t.name, text: toolText(t.description ?? '', t.input_schema) });
    }
  }

  const blobs = new Map(records.filter((o) => o.type === 'api-request-blob').map((o) => [o.hash, o.message]));
  const sent = new Map<string, string[]>();
  const arrived = new Map<string, number>();
  let list: string[] = [];
  for (const r of requests) {
    // Each request repeats the start of an earlier one and adds to it.
    list = [...(sent.get(r.base) ?? list).slice(0, r.keep ?? 0), ...(r.tail ?? [])];
    sent.set(r.id, list);
    for (const h of r.tail ?? []) if (!arrived.has(h)) arrived.set(h, Date.parse(r.timestamp));
  }
  const now = new Set(list);
  for (const [hash, time] of arrived) {
    const m = blobs.get(hash);
    if (!m || m.role === 'assistant') continue;
    const rest: Source = m.role === 'system' ? { origin: 'prompt', who: 'them', name: 'reminder' } : { origin: 'seen', who: null, name: 'the conversation' };
    for (const b of typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content ?? [])) {
      if (b?.type !== 'text' || typeof b.text !== 'string') continue; // tool results come from the transcript, with their source
      const app = /^\s*<(?:system-reminder|local-command|command-)/.test(b.text);
      for (const p of carve(b.text, known, app ? { origin: 'prompt', who: 'them', name: 'reminder' } : rest)) add(p, time, now.has(hash));
    }
  }
  const end = Date.parse(newest.timestamp);
  for (const m of messages) if (m.text && m.time <= end) add({ ...m.source, text: m.text }, m.time, m.time > lastSummary);
  for (const r of results) add({ ...r.source, text: r.text }, r.time, r.time > lastSummary);

  return {
    agent: 'claude-code',
    session: basename(path, '.jsonl'),
    project,
    surface: find('entrypoint') ?? 'unknown',
    version: newest.version ?? null,
    model: newest.params?.model ?? null,
    start,
    end,
    whole: blobs.size > 0,
    knowsFiles,
    pieces: [...pieces.values()].sort((a, b) => a.time - b.time),
  };
}

/** Other sessions can tell whose a skill is when this one's record can't. */
export function settle(trace: Trace, snapshots: readonly Snapshot[]): Trace {
  const owners = new Map<string, Who>();
  for (const s of snapshots) if (s.agent === trace.agent) for (const i of s.items) if (i.kind === 'skill' && i.who) owners.set(i.name, i.who);
  for (const p of trace.pieces) if (p.origin === 'skill' && !p.who) p.who = owners.get(p.name) ?? null;
  return trace;
}

/** For agents whose sessions are only read up to the first answer. */
export function traceOf(s: Snapshot): Trace {
  const pieces = s.items.map((i): Piece => {
    const origin = i.kind;
    const who = i.who ?? (origin === 'prompt' || origin === 'tool' ? 'them' : origin === 'file' ? 'you' : origin === 'mcp' ? 'other' : null);
    const path = origin === 'file' ? (/[\\/]/.test(i.name) ? i.name : s.project ? join(s.project, i.name) : undefined) : undefined;
    return { origin, who, name: origin === 'file' ? basename(i.name) : i.name, text: i.text, time: s.time, still: true, ...(path ? { path } : {}) };
  });
  return { agent: s.agent, session: s.session ?? '', project: s.project, surface: s.surface, version: s.version, model: s.model, start: s.time, end: s.time, whole: false, knowsFiles: s.recorded.includes('file'), pieces };
}
