import { pairs, wordDiff } from './diff.ts';
import { printable } from './text.ts';
import type { Agent, Change, Line, ReadResult } from './types.ts';

export const AGENTS: Record<Agent, string> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode' };

export interface Style {
  color: boolean;
  width: number;
  /** Fold long lines at `width`. Off when the output goes to a file or another program. */
  wrap: boolean;
}

type Paint = (code: number | string, text: string) => string;
export const painter = (color: boolean): Paint => (code, text) => (color && text ? `\u001b[${code}m${text}\u001b[0m` : text);
const [RED, GREEN, YELLOW, CYAN, DIM, BOLD] = [31, 32, 33, 36, 2, 1];
/** Red and struck through, so it can be told from green without seeing either. */
const STRUCK = '31;9';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function day(time: number): string {
  const d = new Date(time);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

const minute = (time: number) => `${day(time)} ${new Date(time).toTimeString().slice(0, 5)}`;
const thousands = (n: number) => n.toLocaleString('en-US');
const plural = (n: number, noun: string) => `${thousands(n)} ${noun}${n === 1 ? '' : 's'}`;
const cut = (s: string, width: number) => (s.length <= width ? s : s.slice(0, Math.max(0, width - 1)).trimEnd() + '…');
const clean = (s: string) => printable(s).replace(/\s+/g, ' ').trim();

function size(change: Change): string {
  if (change.kind === 'mcp' && !change.tokens) return '';
  const n = Math.abs(change.tokens);
  return (change.tokens < 0 ? '-' : '+') + (n >= 10_000 ? Math.round(n / 1000) + 'k' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : n);
}

const update = (change: Change) => (change.sameVersion === false ? change.seen.find((s) => s.fromVersion && s.toVersion) : undefined);

/** Green for what came, red for what went, yellow for what was changed. */
function paintTitle(title: string, paint: Paint): string {
  return title.replace(/^(?:\d+ )?(new|added|now loads|edited|reworded|removed|dropped|no longer loads)\b/, (verb, word: string) =>
    paint(/new|added|now/.test(word) ? GREEN : /edited|reworded/.test(word) ? YELLOW : RED, verb),
  );
}

/** The changes, newest first, under the day they were first seen. */
export function list(changes: Change[], style: Style): string {
  const paint = painter(style.color);
  const rows = changes.map((c) => ({ c, day: day(c.time), title: clean(c.title), size: size(c), version: c.sameVersion ? 'same version' : update(c) ? '→ ' + clean(update(c)!.toVersion!) : '' }));
  const widest = (pick: (r: (typeof rows)[number]) => string) => Math.max(0, ...rows.map((r) => pick(r).length));
  const [agents, sizes, versions] = [widest((r) => AGENTS[r.c.agent]), widest((r) => r.size), Math.min(20, widest((r) => r.version))];
  const room = style.width - (2 + 7 + agents + 4 + sizes + versions + 5 * 2);
  // On a wide screen the numbers stay near the text they belong to.
  const titles = Math.max(24, Math.min(room, 110, widest((r) => r.title)));
  const out: string[] = [];
  rows.forEach((r, i) => {
    if (r.day !== rows[i - 1]?.day) out.push(...(i ? [''] : []), paint(BOLD, r.day));
    const title = cut(r.title, titles);
    const cells = [
      '  ' + paint(DIM, r.c.id),
      AGENTS[r.c.agent].padEnd(agents),
      paint(r.c.who === 'them' ? CYAN : DIM, (r.c.who ?? '?').padEnd(4)),
      paintTitle(title, paint) + ' '.repeat(titles - title.length),
      r.size.padStart(sizes),
      paint(r.c.sameVersion ? YELLOW : DIM, cut(r.version, versions)),
    ];
    out.push(cells.join('  ').trimEnd());
  });
  return out.join('\n');
}

/** One sentence on who changed what. */
export function headline(changes: Change[], period: string, style: Style): string {
  const theirs = changes.filter((c) => c.who === 'them');
  const quiet = theirs.filter((c) => c.sameVersion).length;
  const yours = changes.filter((c) => c.who === 'you').length;
  const parts = [
    theirs.length && `${plural(theirs.length, 'change')} by vendors${quiet ? `, ${thousands(quiet)} of them without a new version` : ''}`,
    yours && `${plural(yours, 'change')} by you`,
  ].filter(Boolean);
  return parts.length ? painter(style.color)(BOLD, `${period}: ${parts.join('; ')}.`) : '';
}

export function legend(changes: Change[]): string {
  const known = "them: text a vendor wrote. you: your files, skills and servers.";
  return `${known}${changes.some((c) => c.who === null) ? " ?: the records don't say whose." : ''} Numbers are tokens, roughly.`;
}

/** What was read, so an empty or short list explains itself. */
export function summary(results: ReadResult[]): string {
  const read = results.filter((r) => r.snapshots.length);
  const total = read.reduce((n, r) => n + r.snapshots.length, 0);
  const lines = [`Read ${plural(total, 'session')}${read.length ? ': ' + read.map((r) => `${AGENTS[r.agent]} ${thousands(r.snapshots.length)}`).join(', ') : ''}. Nothing was changed or sent.`];
  for (const r of results) {
    if (r.note) lines.push(`${AGENTS[r.agent]}: ${clean(r.note)}`);
    if (r.unreadable) lines.push(`${AGENTS[r.agent]}: ${plural(r.unreadable, 'session')} could not be read`);
  }
  return lines.join('\n');
}

export const dim = (text: string, style: Style) => text.split('\n').map((l) => painter(style.color)(DIM, l)).join('\n');

interface Word {
  text: string;
  code?: number | string;
}

/** Sets words into lines that hang under their sign. */
function flow(sign: string, words: Word[], style: Style, paint: Paint): string {
  const lines: string[] = [];
  let [line, used] = [sign, 1];
  for (const w of words) {
    if (style.wrap && used > 1 && used + 1 + w.text.length > style.width) {
      lines.push(line);
      [line, used] = [' ', 1];
    }
    line += ' ' + (w.code ? paint(w.code, w.text) : w.text);
    used += 1 + w.text.length;
  }
  return [...lines, line].join('\n');
}

/** A new wording: the words that went and came, with a little of what stayed around them. */
function rewording(old: string, now: string, style: Style, paint: Paint): string {
  const KEEP = 6;
  const pieces = wordDiff(printable(old), printable(now));
  const words = pieces.flatMap((p, i): Word[] => {
    if (p.kind === '=') {
      const [head, tail] = [i > 0 ? KEEP : 4, i < pieces.length - 1 ? KEEP : 0];
      const kept = p.words.length <= head + tail + 2 ? p.words : [...p.words.slice(0, head), '…', ...(tail ? p.words.slice(-tail) : [])];
      return kept.map((text) => ({ text }));
    }
    // Without color the marks of `git diff --word-diff` show what color would.
    const [open, close] = style.color ? ['', ''] : p.kind === '-' ? ['[-', '-]'] : ['{+', '+}'];
    return p.words.map((text, n) => ({ text: (n ? '' : open) + text + (n < p.words.length - 1 ? '' : close), code: p.kind === '-' ? STRUCK : GREEN }));
  });
  return flow(paint(YELLOW, '~'), words, style, paint);
}

export function show(change: Change, style: Style): string {
  const paint = painter(style.color);
  const owner = change.who === 'them' ? 'them, a vendor wrote it' : change.who === 'you' ? 'you, it comes from your files, skills or servers' : "?, the records don't say";
  const { sameVersion } = change;
  const step = update(change);
  const field = (name: string, value: string) => `${paint(DIM, name.padEnd(8))} ${value}`;
  const out = [
    field('agent', AGENTS[change.agent]),
    field('who', owner),
    field('size', [size(change) && `${size(change)} tokens, roughly`, `${change.added.length} added, ${change.removed.length} removed`].filter(Boolean).join('; ')),
    ...(sameVersion || step ? [field('version', sameVersion ? 'the same before and after' : clean(`${step!.fromVersion} → ${step!.toVersion}`))] : []),
  ];
  const seen = [...change.seen].sort((a, b) => a.after - b.after);
  seen.slice(0, 6).forEach((s, i) => {
    const place = [s.surface, s.model].filter(Boolean).join(', ');
    out.push(field(i ? '' : 'seen', `${minute(s.after)}${s.before < s.after ? `, not yet on ${minute(s.before)}` : ''}  ${paint(DIM, clean(place))}`));
  });
  if (seen.length > 6) out.push(field('', `and ${seen.length - 6} more`));
  if (sameVersion) {
    out.push('', dim("No update brought this. It came from the vendor's server, or from a setting, plan or\nconnection that changed on your side. The records can't tell which.", style));
  }
  // Whole files and skill descriptions are one entry with many lines; edits are one line each.
  const print = (sign: string, code: number, lines: Line[]) =>
    lines.flatMap((l) => l.text.split('\n').map((t) => (style.wrap ? flow(paint(code, sign), printable(t).split(/\s+/).filter(Boolean).map((text) => ({ text, code })), style, paint) : `${paint(code, `${sign} ${printable(t)}`)}`)));
  for (const item of new Set([...change.removed, ...change.added].map((l) => l.item))) {
    const of = (lines: Line[]) => lines.filter((l) => l.item === item);
    const p = pairs(of(change.added), of(change.removed));
    out.push('', paint(BOLD, clean(item)), ...p.reworded.map(([old, now]) => rewording(old.text, now.text, style, paint)), ...print('-', RED, p.removed), ...print('+', GREEN, p.added));
  }
  return out.join('\n');
}
