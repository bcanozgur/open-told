import { basename, join } from 'node:path';
import { findFiles, parseJson, readLines } from '../files.ts';
import { settleOwners, skillOwners } from '../skills.ts';
import { toolText } from '../text.ts';
import type { Item, Kind, ReadOptions, ReadResult, Snapshot } from '../types.ts';

type Owner = ReturnType<typeof skillOwners>;

/** Claude Code 2.1.300 was the first version to record prompts; older files can't have any. */
const FIRST_RECORDED = Date.parse('2026-10-14T00:00:00Z');

/** Requests of the conversation itself, not of a subagent or a helper. An output style is named after a colon. */
export const isMain = (querySource: unknown): boolean => /^(?:repl_main_thread(?::.*)?|sdk)$/.test(String(querySource));

const NEEDLES = ['"type":"api-request-shape"', '"type":"api-request"', '"type":"attachment"'].map((s) => Buffer.from(s));

export function readClaude({ home, env, onProgress }: ReadOptions): ReadResult {
  const root = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const files = findFiles(join(root, 'projects'), /\.jsonl$/, /^subagents$/).filter(
    (f) => f.modified >= FIRST_RECORDED && !/[\\/]agent-[^\\/]*$/.test(f.path),
  );
  const snapshots: Snapshot[] = [];
  const seen = new Set<string>();
  let unreadable = 0;
  const owner = skillOwners(home, root);
  files.forEach((file, i) => {
    try {
      const found = readSession(file.path, owner);
      // A forked session starts with a copy of its parent's records.
      if (found && !seen.has(found.key)) {
        seen.add(found.key);
        snapshots.push(found.snapshot);
      }
    } catch {
      unreadable++;
    }
    onProgress?.(i + 1, files.length);
  });
  settleOwners(snapshots);
  return { agent: 'claude-code', snapshots, unreadable };
}

function readSession(path: string, owner: Owner): { key: string; snapshot: Snapshot } | null {
  const shapes = new Map<string, any>();
  const attachments = new Map<string, any>();
  let surface = '';
  let project = '';
  let result: { key: string; snapshot: Snapshot } | null = null;

  readLines(path, (line) => {
    // Only these three record types are parsed. Messages are never looked into.
    if (!NEEDLES.some((n) => line.includes(n))) return true;
    const o = parseJson(line);
    if (!o) return true;
    if (o.entrypoint) surface ||= o.entrypoint;
    if (o.cwd) project ||= o.cwd;
    if (o.type === 'attachment' && o.attachment?.type) {
      const type: string = o.attachment.type;
      if (!attachments.has(type)) attachments.set(type, o.attachment);
    } else if (o.type === 'api-request-shape') {
      shapes.set(o.shapeHash, o.shape);
    } else if (o.type === 'api-request' && isMain(o.querySource)) {
      const shape = shapes.get(o.shapeHash);
      if (!shape) return true;
      const { items, recorded } = pieces(shape, attachments, owner, project);
      const names = new Set((shape.tools ?? []).map((t: any) => t?.name));
      result = {
        key: `${o.timestamp} ${o.shapeHash}`,
        snapshot: {
          agent: 'claude-code',
          surface: surface || 'unknown',
          mode: mode(names.has('REPL'), /:outputStyle:(.+)$/.exec(o.querySource)?.[1]),
          version: o.version ?? null,
          model: o.params?.model ?? null,
          time: Date.parse(o.timestamp),
          session: basename(path, '.jsonl'),
          project,
          items,
          recorded,
        },
      };
      return false;
    }
    return true;
  });
  return result;
}

function mode(code: boolean, style?: string): Snapshot['mode'] {
  const prompt = [code && 'code mode', style && 'style ' + style].filter(Boolean).join(', ');
  return { ...(prompt ? { prompt } : {}), ...(code ? { tool: 'code mode' } : {}) };
}

/** In code mode the one REPL tool lists the others in a row; a name a line keeps a change to that list short. */
const oneNameALine = (text: string) => text.replace(/^(.*Also callable as tools\..*?schema: )(.*)$/m, (_, head: string, names: string) => [head, ...names.split(', ').map((n) => 'also callable: ' + n)].join('\n'));

function pieces(shape: any, attachments: Map<string, any>, owner: Owner, project: string) {
  const items: Item[] = [];
  const recorded: Kind[] = ['prompt', 'tool'];

  const system = Array.isArray(shape.system) ? shape.system.map((b: any) => b?.text ?? '').join('\n') : String(shape.system ?? '');
  // The first block is a billing line with a build id, not text for the model.
  items.push({ kind: 'prompt', name: 'system prompt', text: system.replace(/^x-anthropic-billing-header:.*$/m, '') });

  const servers = new Map<string, Set<string>>();
  const addServer = (name: string) => {
    const tools = servers.get(name) ?? new Set();
    servers.set(name, tools);
    return tools;
  };
  const addMcp = (name: string) => {
    const [, server, ...tool] = name.split('__');
    if (server) addServer(server).add(tool.join('__'));
  };
  for (const tool of shape.tools ?? []) {
    if (typeof tool?.name !== 'string') continue;
    if (tool.name.startsWith('mcp__')) addMcp(tool.name);
    else items.push({ kind: 'tool', name: tool.name, text: toolText(oneNameALine(tool.description ?? ''), tool.input_schema) });
  }

  const deferred = attachments.get('deferred_tools_delta');
  for (const name of deferred?.addedNames ?? []) if (String(name).startsWith('mcp__')) addMcp(name);
  // Code mode names its servers in a sentence instead: 'connected servers are "a", "b.c d"'.
  const named = /connected servers?[^"]*((?:"[^"]+"(?:, | and |, and )?)+)/.exec(String(attachments.get('repl_mcp_servers')?.content ?? ''));
  for (const m of named?.[1]!.matchAll(/"([^"]+)"/g) ?? []) addServer(m[1]!.replace(/[^\w-]/g, '_'));
  // With tools of one server only, the list of servers is somewhere we don't know.
  if (deferred || named) {
    recorded.push('mcp');
    for (const [name, tools] of servers) items.push({ kind: 'mcp', name, text: [...tools].sort().join('\n') });
  }

  const instructions = attachments.get('instructions');
  if (instructions) {
    recorded.push('file');
    for (const f of instructions.files ?? []) {
      // AutoMem is Claude's own notebook: Claude writes it, neither you nor the vendor.
      if (typeof f?.path === 'string' && f.type !== 'AutoMem') items.push({ kind: 'file', name: f.path, text: f.content ?? '' });
    }
  }

  const listing = attachments.get('skill_listing');
  if (typeof listing?.content === 'string' && Array.isArray(listing.names)) {
    recorded.push('skill');
    const content = '\n' + listing.content;
    const starts = (listing.names as string[]).map((name) => ({ name, at: Math.min(...[`\n- ${name}:`, `\n- ${name} (`].map((s) => content.indexOf(s)).filter((at) => at >= 0)) })).filter((s) => Number.isFinite(s.at)).sort((a, b) => a.at - b.at);
    starts.forEach((s, i) => {
      items.push({ kind: 'skill', name: s.name, text: content.slice(s.at + 1, starts[i + 1]?.at).trim(), who: owner(s.name, project) });
    });
  }
  return { items, recorded };
}
