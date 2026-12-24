import type { Origin, Piece } from './trace.ts';

// No imports from Node here: the page runs this file in the browser.

export interface Hit {
  piece: Piece;
  /** Counted from 1, within the piece. */
  line: number;
  /** The line, or the part of a long one around the match. */
  text: string;
  /** Which of the words it has. */
  words: string[];
}

export interface Group {
  origin: Origin;
  who: Piece['who'];
  hits: Hit[];
  /** How many there were before the list was cut. */
  total: number;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Finds a word at the start of a word, so "commit" also finds "commits" and "committed". */
export const matcher = (word: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}_])${word.trim().split(/\s+/).map(escapeRe).join('\\s+')}`, 'iu');

/** Words that make a sentence an instruction rather than a mention. */
const ORDERS = /(?<![\p{L}\p{N}_])(?:never|always|must|don't|do not|avoid|only|should|prefer|instead of|make sure|unless|asla|sakın|her zaman|mutlaka|sadece|yapma)(?![\p{L}\p{N}_])/iu;

const MOST = 320;

/** The sentence or two around the first match in a line that is a whole paragraph. */
export function excerpt(line: string, at: number, most = MOST): string {
  if (line.length <= most) return line;
  let from = Math.max(0, at - Math.floor(most / 3));
  const sentence = Math.max(...['. ', '! ', '? ', '; '].map((end) => line.lastIndexOf(end, at)));
  if (sentence >= 0 && at - sentence < most * 0.6) from = sentence + 2;
  else if (at < most / 2) from = 0;
  const to = Math.min(line.length, from + most);
  return (from ? '…' : '') + line.slice(from, to).trim() + (to < line.length ? '…' : '');
}

const ENDS = /[.!?:;。]["')\]*`_]*\s*$/;
const STARTS = /^\s*(?:[-*+>|#]|\d+[.)]\s|```|$)/;

/** A sentence that was broken over several lines, whole again. Returns it with where line `i` starts in it. */
export function paragraph(lines: readonly string[], i: number): { text: string; offset: number } {
  let [from, to, size] = [i, i, lines[i]!.length];
  while (from > 0 && size < MOST * 2 && !STARTS.test(lines[from]!) && lines[from - 1]!.trim() && !/^\s*(?:#|```|\|)/.test(lines[from - 1]!) && !ENDS.test(lines[from - 1]!)) size += lines[--from]!.length;
  if (!/^\s*(?:#|```|\|)/.test(lines[i]!)) while (to + 1 < lines.length && size < MOST * 2 && !ENDS.test(lines[to]!) && !STARTS.test(lines[to + 1]!)) size += lines[++to]!.length;
  const before = lines.slice(from, i).map((l) => l.trim()).join(' ');
  return { text: lines.slice(from, to + 1).map((l) => l.trim()).join(' '), offset: before ? before.length + 1 : 0 };
}

/** Instructions first, in the order of how directly they come from you; then the things it only read. */
export const ORDER: readonly Origin[] = ['chat', 'file', 'memory', 'hook', 'skill', 'prompt', 'tool', 'mcp', 'summary', 'seen'];

/** Every line that has one of the words, by where it came from, the most telling ones first. */
export function search(pieces: readonly Piece[], words: readonly string[], most = Infinity): Group[] {
  const tests = [...new Set(words.map((w) => w.trim()).filter(Boolean))].map((word) => ({ word, test: matcher(word) }));
  if (!tests.length) return [];
  const groups = new Map<string, Map<string, Hit & { score: number }>>();
  for (const piece of pieces) {
    const all = piece.text.split('\n');
    // Output and code are quoted line by line; only prose has sentences.
    const prose = piece.origin !== 'seen' && piece.origin !== 'tool';
    all.forEach((raw, i) => {
      const found = tests.map(({ word, test }) => ({ word, at: raw.search(test) })).filter((f) => f.at >= 0);
      if (!found.length) return;
      const { text: full, offset } = prose ? paragraph(all, i) : { text: raw.trim(), offset: 0 };
      const text = excerpt(full.replace(/^[-*] +/, ''), offset + Math.max(0, Math.min(...found.map((f) => f.at)) - (raw.length - raw.trimStart().length)));
      const words = tests.filter(({ test }) => test.test(text)).length;
      const score = Math.max(found.length, words) * 4 + (ORDERS.test(text) ? 3 : 0) + (piece.still ? 1 : 0) - (/^#+ /.test(raw) ? 6 : 0);
      const at = piece.origin + ' ' + piece.who;
      const lines = groups.get(at) ?? new Map();
      groups.set(at, lines);
      // The same output is often read again and again. Once is enough.
      const key = (piece.origin === 'seen' ? '' : piece.name) + '\u0000' + text;
      const had = lines.get(key);
      if (had && had.score >= score) return;
      lines.set(key, { piece, line: i + 1, text, words: found.map((f) => f.word), score });
    });
  }
  return [...groups.values()]
    .map((lines) => {
      // A heading says what comes next. It is only worth quoting when nothing else is.
      const said = [...lines.values()].filter((h) => !/^#+ /.test(h.text));
      const all = (said.length ? said : [...lines.values()]).sort((a, b) => b.score - a.score || b.piece.time - a.piece.time);
      const { origin, who } = all[0]!.piece;
      return { origin, who, total: all.length, hits: all.slice(0, most).map(({ score: _, ...hit }) => hit) };
    })
    .sort((a, b) => ORDER.indexOf(a.origin) - ORDER.indexOf(b.origin) || b.total - a.total);
}
