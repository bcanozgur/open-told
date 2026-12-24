import { homedir } from 'node:os';
import { dater, lineOnDisk, untold } from './evidence.ts';
import type { Untold } from './evidence.ts';
import { AGENTS, day, painter, type Style } from './render.ts';
import { search, type Group, type Hit } from './search.ts';
import { printable, tokens } from './text.ts';
import { claudeRoot, settle, type Origin, type Speaker, type Trace } from './trace.ts';
import type { Snapshot } from './types.ts';

export interface Found extends Hit {
  /** "~/.claude/CLAUDE.md:5", "system prompt", ... */
  place: string;
  /** "since 15 Dec 2026, 2.1.340; the 40 sessions before didn't have it" */
  since: string | null;
}

export interface Answer {
  words: string[];
  groups: (Omit<Group, 'hits'> & { hits: Found[] })[];
  untold: Untold[];
  /** Origins that were searched and had nothing. */
  silent: Origin[];
}

/** Whose words they are, as a heading. */
export function speaker(origin: Origin, who: Speaker | null, agent: Trace['agent']): string {
  if (origin === 'chat') return 'You, in this chat';
  if (origin === 'file') return 'You, in a file it loads';
  if (origin === 'hook') return who === 'you' ? 'You, through a hook' : who === 'them' ? 'The desktop app' : who === 'other' ? "A plugin's hook" : 'A hook';
  if (origin === 'memory') return 'The agent, in its own notes';
  if (origin === 'summary') return 'The agent, summing up earlier talk';
  if (origin === 'seen') return who ? 'Something it read' : 'In the chat, not clear from whom';
  if (origin === 'mcp') return 'An MCP server';
  if (origin === 'skill') return who === 'you' ? 'You, in a skill' : who === 'them' ? `${AGENTS[agent]}, in a skill` : who === 'other' ? 'A plugin you installed, in a skill' : 'A skill';
  if (who === null) return 'In its instructions, not clear from whom';
  return `${AGENTS[agent]}, ${origin === 'tool' ? 'in a tool description' : 'in its own instructions'}`;
}

const NOUNS: Record<Origin, string> = { chat: 'your messages', file: 'your files', memory: 'its notes', hook: 'hooks', skill: 'skills', prompt: 'the system prompt', tool: 'built-in tools', mcp: 'MCP servers', summary: 'summaries', seen: 'things it read' };

export const short = (path: string, home = homedir()) => (path === home || /^[\\/]/.test(path.slice(home.length)) && path.startsWith(home) ? '~' + path.slice(home.length) : path);

export const REASONS: Record<Untold['why'], string> = {
  absent: 'this file was not loaded',
  newer: 'the file was loaded without this line',
  after: 'the file was created or changed after this session',
  scoped: 'not loaded: this file only counts when the agent works with the files it is about',
};

export function answer(trace: Trace, words: string[], snapshots: readonly Snapshot[], home = homedir(), env: Record<string, string | undefined> = process.env): Answer {
  settle(trace, snapshots);
  const since = dater(trace, snapshots, home);
  const groups = search(trace.pieces, words, 5).map((g) => ({
    ...g,
    // What it read can be anything. A few lines are enough to see whether it matters.
    hits: g.hits.slice(0, g.origin === 'seen' ? 3 : 5).map((hit): Found => {
      const raw = hit.piece.text.split('\n')[hit.line - 1] ?? '';
      const line = hit.piece.path && hit.piece.origin === 'file' ? lineOnDisk(hit.piece.path, raw, hit.line) : null;
      const first = since(hit.piece, raw);
      return {
        ...hit,
        place: hit.piece.path ? short(hit.piece.path, home) + (line ? `:${line}` : '') : hit.piece.name,
        since: first && (first.without ? `since ${day(first.time)}${first.version ? `, ${first.version}` : ''}; the ${first.without === 1 ? 'session' : `${first.without} sessions`} before didn't have it` : `as old as the records, ${day(first.time)}`),
      };
    }),
  }));
  const had = new Set(trace.pieces.map((p) => p.origin));
  const missed = untold(trace, words, home, claudeRoot(home, env));
  // Files that came later explain little. They only matter when there is nothing better.
  const missing = missed.filter((u) => u.why !== 'after');
  return { words, groups, untold: missing.length ? missing.slice(0, 8) : missed.slice(0, 3), silent: [...had].filter((o) => !groups.some((g) => g.origin === o)) };
}

const list = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** The evidence as text: for a terminal, and for the agent that has to answer with it. */
export function report(trace: Trace, a: Answer, style: Style, home = homedir()): string {
  const paint = painter(style.color);
  const colors: Record<string, number> = { you: 33, them: 36, other: 35, agent: 2 };
  const size = tokens(trace.pieces.reduce((n, p) => n + p.text.length, 0));
  const out = [
    paint(2, `${AGENTS[trace.agent]}${trace.version ? ' ' + printable(trace.version) : ''}, session ${trace.session.slice(0, 8)} of ${day(trace.start)} in ${printable(short(trace.project, home)) || 'an unknown folder'}.`),
    paint(2, `Searched the ${size.toLocaleString('en-US')} tokens it was told${trace.whole ? '' : ' at the start; open-told reads no further for this agent'}, for: ${printable(a.words.join(', '))}`),
  ];
  for (const g of a.groups) {
    const { who } = g;
    out.push('', paint(1, speaker(g.origin, who, trace.agent)) + paint(2, g.total > g.hits.length ? `  ${g.hits.length} of ${g.total}` : ''));
    for (const h of g.hits) {
      out.push(`  ${paint(colors[who ?? 'other'] ?? 35, `"${printable(h.text)}"`)}`);
      const notes = [printable(h.place), h.since && printable(h.since), !h.piece.still && 'no longer in context'].filter(Boolean);
      out.push(paint(2, `    ${notes.join(' · ')}`));
    }
  }
  if (!a.groups.length) out.push('', paint(1, 'Nobody told it.'), '  No line it was given has any of these words. Try others before you rely on this:', '  the rule may be worded differently.');
  if (a.untold.length) {
    out.push('', paint(1, 'In your files, but it never got this'));
    for (const u of a.untold) out.push(`  "${printable(u.text)}"`, paint(2, `    ${printable(short(u.path, home))}:${u.line} · ${REASONS[u.why]}`));
  }
  if (a.groups.length && a.silent.length) out.push('', paint(2, `Nothing in ${list(a.silent.map((o) => NOUNS[o]))}.`));
  if (!trace.pieces.some((p) => p.origin === 'prompt')) out.push('', paint(2, "This record doesn't hold the agent's own instructions, so they weren't searched."));
  if (!trace.knowsFiles) out.push('', paint(2, "This record doesn't say which instruction files were loaded."));
  return out.join('\n');
}
