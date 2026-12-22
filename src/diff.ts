import type { Line } from './types.ts';

/** Lines that open with the same words are wordings of one rule. */
export const rule = (line: Line) => line.item + '\u0000' + (line.text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).slice(0, 6).join(' ');

/** Sorts a change into rules that got a new wording, and lines that are only new or only gone. */
export function pairs(added: Line[], removed: Line[]): { reworded: [old: Line, now: Line][]; added: Line[]; removed: Line[] } {
  const old = new Map<string, Line[]>();
  for (const l of removed) old.set(rule(l), [...(old.get(rule(l)) ?? []), l]);
  const reworded: [Line, Line][] = [];
  const fresh = added.filter((l) => {
    const before = old.get(rule(l))?.shift();
    if (before) reworded.push([before, l]);
    return !before;
  });
  const taken = new Set(reworded.map(([before]) => before));
  return { reworded, added: fresh, removed: removed.filter((l) => !taken.has(l)) };
}

export interface Piece {
  kind: '=' | '-' | '+';
  words: string[];
}

/** What changed between two wordings, word by word. */
export function wordDiff(before: string, after: string): Piece[] {
  const [a, b] = [before, after].map((s) => s.split(/\s+/).filter(Boolean)) as [string[], string[]];
  if (a.length * b.length > 4_000_000) return [{ kind: '-', words: a }, { kind: '+', words: b }];
  // Longest common subsequence, from the end so it can be walked from the start.
  const width = b.length + 1;
  const common = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i * width + j] = a[i] === b[j] ? common[(i + 1) * width + j + 1]! + 1 : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
    }
  }
  const runs: { same: string[]; gone: string[]; fresh: string[] }[] = [{ same: [], gone: [], fresh: [] }];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    let run = runs.at(-1)!;
    if (i < a.length && j < b.length && a[i] === b[j]) {
      if (run.gone.length || run.fresh.length) runs.push((run = { same: [], gone: [], fresh: [] }));
      run.same.push(a[i]!);
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) run.gone.push(a[i++]!);
    else run.fresh.push(b[j++]!);
  }
  // One word that stayed between two changes only makes both harder to read.
  const out: typeof runs = [];
  for (const run of runs) {
    const last = out.at(-1);
    if (last && run.same.length < 2 && (run.gone.length || run.fresh.length)) {
      last.gone.push(...run.same, ...run.gone);
      last.fresh.push(...run.same, ...run.fresh);
    } else out.push(run);
  }
  return out.flatMap((r) => [{ kind: '=' as const, words: r.same }, { kind: '-' as const, words: r.gone }, { kind: '+' as const, words: r.fresh }]).filter((p) => p.words.length);
}

/** A line as a person would say it: without markdown, comment marks or the path of a parameter. */
function plain(text: string): string {
  const parameter = /^([\w$.[\]]+)\.description: (.*)$/.exec(text);
  const name = parameter?.[1]!.split('.').filter((p) => !/^(items|\w*\[\])$/.test(p)).at(-1);
  return (parameter ? (name ? `${name}: ` : '') + parameter[2]! : text)
    .replace(/^[#\-*/\s]+/, '')
    .replace(/\s*\*\/$/, '')
    .replace(/\*\*/g, '');
}

const longest = (lines: Line[]) => lines.reduce((a, b) => (b.text.length > a.text.length ? b : a));
const start = (s: string, words: number) => {
  const all = s.split(/\s+/);
  return all.length <= words ? s : all.slice(0, words).join(' ') + '…';
};

/** The part of a new wording that tells it from the old one. */
function newWords([before, now]: [Line, Line]): string {
  const pieces = wordDiff(plain(before.text), plain(now.text));
  const most = (kind: Piece['kind']) => pieces.filter((p) => p.kind === kind).map((p) => p.words.join(' ')).reduce((a, b) => (b.length > a.length ? b : a), '');
  const [fresh, gone] = [most('+'), most('-')];
  if (!fresh && !gone) return 'other spacing';
  return gone.length > fresh.length * 2 ? `now without "${gone}"` : `now "${fresh}"`;
}

/** What a change says, in a few words. */
export function gist(added: Line[], removed: Line[], preferHeadings = false): string {
  const p = pairs(added, removed);
  const options = p.added.flatMap((l) => {
    const m = /^(?:.*?([\w$]+)\.(?:items\.)?)?enum\[\]: (.+)$/.exec(l.text);
    return m ? [{ name: m[1], value: m[2]! }] : [];
  });
  if (options.length > p.added.length / 2) {
    const [first] = options;
    return `${options.length} new ${options.length === 1 ? 'option' : 'options'}${first!.name ? ' for ' + first!.name : ''}: ${options.slice(0, 3).map((o) => o.value).join(', ')}${options.length > 3 ? '…' : ''}`;
  }
  const pick = (lines: Line[]) => plain(((preferHeadings && lines.find((l) => /^#+ /.test(l.text))) || (preferHeadings ? lines[0]! : longest(lines))).text);
  if (p.added.length) return 'added: ' + pick(p.added);
  if (p.reworded.length) {
    const pair = p.reworded.reduce((a, b) => (b[1].text.length > a[1].text.length ? b : a));
    return `reworded: ${start(plain(pair[1].text), 5)} ${newWords(pair)}`;
  }
  return 'removed: ' + pick(p.removed);
}
