import { createHash } from 'node:crypto';
import { gist, rule } from './diff.ts';
import { normalizer, tokens } from './text.ts';
import type { Agent, Change, Kind, Line, Sighting, Snapshot, Who } from './types.ts';

const DAY = 86_400_000;

/**
 * Finds what changed between sessions.
 *
 * Comparing each session with the one before it doesn't work: prompts also differ by model, by app
 * and by settings, so most differences are no change at all. Instead each line of text is followed
 * through all comparable sessions. A line that was missing and then stays, or was there and then
 * stays away, is a change. A line that comes and goes belongs to a setting, and is left out.
 */
export function findChanges(snapshots: Snapshot[], home: string): Change[] {
  const changes: Change[] = [];
  for (const [agent, all] of groupBy(snapshots, (s) => s.agent)) {
    const sorted = [...all].sort((a, b) => a.time - b.time);
    const lines = lineReader(home);
    changes.push(
      ...foldServers([...vendorText(agent, sorted, 'prompt', lines), ...vendorText(agent, sorted, 'tool', lines), ...lists(agent, sorted, 'skill'), ...lists(agent, sorted, 'mcp')]),
      ...fileSets(agent, sorted, home),
      ...fileEdits(agent, sorted, home),
    );
  }
  return changes.sort((a, b) => b.time - a.time || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------- shared pieces

function groupBy<T, K>(items: Iterable<T>, key: (item: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list) list.push(item);
    else out.set(k, [item]);
  }
  return out;
}

interface Step {
  /** Index of the first session after the change. */
  index: number;
  appeared: boolean;
  /** First session of the stretch before, and end (exclusive) of the stretch after. */
  from: number;
  to: number;
}

/**
 * The points where a line appeared for good or went away for good. Empty when it never changed or
 * when it comes and goes. `least` is how many sessions must agree on each side, `times` when the
 * sessions ran.
 */
export function steps(present: readonly boolean[], least: number, times?: readonly number[]): Step[] {
  const runs = stretches(present);
  if (runs.length > 3) return [];
  // An exception is fine in a long stretch. In a short one it means the line depends on something else.
  if (runs.some((r) => r.exceptions > (r.end - r.start < 6 ? 0 : Math.max(1, (r.end - r.start) * 0.05)))) return [];
  // There and gone again within a day is a setting or a trial, not a change.
  const middle = runs.length === 3 ? runs[1]! : null;
  if (middle && times && times[middle.end - 1]! - times[middle.start]! < DAY) return [];
  const out: Step[] = [];
  for (let r = 1; r < runs.length; r++) {
    const before = runs[r - 1]!;
    const after = runs[r]!;
    if (before.end - before.start >= least && after.end - after.start >= least) {
      out.push({ index: after.start, appeared: after.value, from: before.start, to: after.end });
    }
  }
  return out;
}

/** Splits a line's history into stretches where it was there and stretches where it wasn't. */
function stretches(present: readonly boolean[]): { start: number; end: number; value: boolean; exceptions: number }[] {
  const n = present.length;
  const runs: ReturnType<typeof stretches> = [];
  for (let i = 0; i < n; i++) {
    const value = present[i]!;
    const last = runs.at(-1);
    if (last?.value === value) last.end = i + 1;
    // One session that disagrees with both its neighbours is an exception, not a change.
    else if (last && i + 1 < n && present[i + 1] === last.value) {
      last.end = i + 1;
      last.exceptions++;
    } else runs.push({ start: i, end: i + 1, value, exceptions: 0 });
  }
  return runs;
}

function sighting(sessions: Snapshot[], index: number, model: string | null): Sighting {
  const before = sessions[index - 1]!;
  const after = sessions[index]!;
  return { surface: after.surface, model, project: after.project, before: Math.min(before.time, after.time), after: after.time, fromVersion: before.version, toVersion: after.version };
}

const key = (line: Line) => line.item + '\u0000' + line.text;

function change(agent: Agent, who: Who | null, kind: Kind, added: Line[], removed: Line[], sameVersion: boolean | null, seen: Sighting[], title: string, server: string | null = null): Change {
  // Of an MCP server only the name is known for sure, not how much text it adds.
  const size = (lines: Line[]) => (kind === 'mcp' ? 0 : lines.reduce((sum, l) => sum + l.text.length + 1, 0));
  const time = Math.min(...seen.map((s) => s.after));
  const id = createHash('sha1')
    .update(JSON.stringify([agent, kind, who, time, added.map(key).sort(), removed.map(key).sort()]))
    .digest('hex')
    .slice(0, 7);
  return { id, agent, who, kind, time, title, added, removed, tokens: tokens(size(added) - size(removed)), sameVersion, seen, server };
}

/** Connecting one server can add prompt text and a skill as well. To you that was one act, so it is one change. */
function foldServers(changes: Change[]): Change[] {
  const brought = new Map<Change, Change[]>();
  const rest = changes.filter((c) => {
    if (c.kind === 'mcp' || !c.server) return true;
    const lines = (o: Change) => (c.added.length ? o.added : o.removed);
    const host = changes.find((o) => o.kind === 'mcp' && lines(o).some((l) => l.item === c.server) && Math.abs(o.time - c.time) < DAY);
    if (host) brought.set(host, [...(brought.get(host) ?? []), c]);
    return !host;
  });
  const words: Record<Kind, string> = { prompt: 'prompt text', tool: 'tools', skill: 'a skill', file: 'files', mcp: 'servers' };
  const fold = (title: string, parts: Change[], host?: Change): Change => {
    const all = host ? [host, ...parts] : parts;
    const what = [...new Set(parts.map((p) => words[p.kind]))].join(' and ');
    const lines = (side: 'added' | 'removed') => all.flatMap((p) => p[side]);
    const full = change(all[0]!.agent, 'you', 'mcp', lines('added'), lines('removed'), null, all[0]!.seen, `${title}, with ${what}`);
    return { ...full, tokens: parts.reduce((sum, p) => sum + p.tokens, 0) };
  };
  // Several servers often go at once, when a session starts without them.
  const loose = groupBy(rest.filter((c) => c.kind !== 'mcp' && c.server), (c) => `${Math.floor(c.time / DAY)} ${c.added.length > 0}`);
  return [
    ...rest.filter((c) => c.kind === 'mcp' || !c.server).map((c) => (brought.has(c) ? fold(c.title, brought.get(c)!, c) : c)),
    ...[...loose.values()].flatMap((group) => {
      const servers = [...new Set(group.map((c) => c.server!))];
      return servers.length < 2 ? group : [fold(`${names(servers, 2)} ${group[0]!.added.length ? 'connected' : 'disconnected'}`, group)];
    }),
  ];
}

// ---------------------------------------------------------------- the vendor's text

type LineReader = (snapshot: Snapshot, kind: Kind) => Map<string, Line>;

/** What is left of a budget, not a rule. */
const COUNTER = /^<total_tokens>/;

/** A session's prompt or tool lines, by normalized text. */
function lineReader(home: string): LineReader {
  const cache = new Map<string, Map<string, Line>>();
  return (snapshot, kind) => {
    const out = new Map<string, Line>();
    for (const item of snapshot.items) {
      if (item.kind !== kind) continue;
      const cacheKey = snapshot.project + '\u0000' + item.name + '\u0000' + item.text;
      let lines = cache.get(cacheKey);
      if (!lines) {
        lines = new Map();
        const normalize = normalizer(home, snapshot.project);
        for (const raw of item.text.split('\n')) {
          const text = normalize(raw);
          if (/[\p{L}\p{N}].*[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(text) && !COUNTER.test(text)) lines.set(item.name + '\u0000' + text, { item: item.name, text: raw.trim() });
        }
        cache.set(cacheKey, lines);
      }
      for (const [k, line] of lines) if (!out.has(k)) out.set(k, line);
    }
    return out;
  };
}

interface Draft {
  added: Map<string, Line>;
  removed: Map<string, Line>;
  sameVersion: boolean | null;
  seen: Sighting[];
  /** Tools that are new or gone as a whole. */
  fresh: Set<string>;
  gone: Set<string>;
  /** The MCP server that brought this text along or took it away. */
  server: string | null;
}

const draftAt = (seen: Sighting[], server: string | null = null): Draft => ({ added: new Map(), removed: new Map(), sameVersion: null, seen, fresh: new Set(), gone: new Set(), server });

function vendorText(agent: Agent, all: Snapshot[], kind: 'prompt' | 'tool', read: LineReader): Change[] {
  const drafts: Draft[] = [];
  const usable = all.filter((s) => s.recorded.includes(kind));
  for (const sessions of groupBy(usable, (s) => s.surface + '|' + (s.mode[kind] ?? '')).values()) {
    // All models together first: most text is shared, and more sessions make a surer answer.
    const known = new Set<string>();
    drafts.push(...follow(sessions, null, kind, read, known));
    // An app and a terminal on different versions take turns for a while. In order of version they don't.
    const byVersion = sessions.filter((s) => s.version !== null).sort((a, b) => compareVersions(a.version!, b.version!) || a.time - b.time);
    drafts.push(...follow(byVersion, null, kind, read, known, true));
    // Then each model alone, for text only that model gets.
    for (const [model, own] of groupBy(sessions, (s) => s.model)) drafts.push(...follow(own, model, kind, read, known));
  }
  return merge(drafts).map((d) => {
    const added = [...d.added.values()];
    const removed = [...d.removed.values()];
    const title = kind === 'prompt' ? promptTitle(added, removed) : toolTitle(d);
    // The vendor wrote this text, but you brought it in by connecting something.
    if (d.server) return change(agent, 'you', kind, added, removed, null, d.seen, `${d.server} ${added.length ? 'connected' : 'disconnected'}, ${title}`, d.server);
    return change(agent, 'them', kind, added, removed, d.sameVersion, d.seen, title);
  });
}

function follow(sessions: Snapshot[], model: string | null, kind: Kind, read: LineReader, known: Set<string>, byVersion = false): Draft[] {
  if (sessions.length < 4) return [];
  const all = new Map<string, { line: Line; present: boolean[]; anyWording: boolean[] }>();
  const rules = new Map<string, boolean[]>();
  sessions.forEach((s, i) => {
    for (const [k, line] of read(s, kind)) {
      let entry = all.get(k);
      if (!entry) {
        const name = rule(line);
        let anyWording = rules.get(name);
        if (!anyWording) rules.set(name, (anyWording = new Array(sessions.length).fill(false)));
        all.set(k, (entry = { line, present: new Array(sessions.length).fill(false), anyWording }));
      }
      entry.present[i] = true;
      entry.anyWording[i] = true;
    }
  });
  const hits: { k: string; line: Line; step: Step; index: number; proof: Proof }[] = [];
  const times = sessions.map((s) => s.time);
  const has = (i: number, name: string) => sessions[i]?.items.some((item) => item.kind === kind && item.name === name) ?? false;
  for (const [k, { line, present, anyWording }] of all) {
    // One model alone has fewer sessions around it to confirm a change, so it needs more of its own.
    for (const step of steps(present, model === null ? 2 : 3, byVersion ? undefined : times)) {
      // Each wording of a rule may come once while the rule itself comes and goes with a setting.
      const reworded = anyWording[step.index - 1] && anyWording[step.index];
      if (!reworded && stretches(anyWording).length > 3) continue;
      const direction = (step.appeared ? '+' : '-') + k;
      if (known.has(direction)) continue;
      const proof = evidence(sessions, present, step);
      if (!proof.sameSetup) continue; // you switched models or a setting; nobody changed the text
      if (byVersion && proof.to === null) continue;
      known.add(direction);
      hits.push({ k, line, step, index: step.index, proof });
    }
  }
  // A session or two can lie between the last one with the old wording and the first with the new.
  const newWordings = groupBy(hits.filter((h) => h.step.appeared), (h) => rule(h.line));
  for (const old of hits) {
    if (old.step.appeared) continue;
    const next = newWordings.get(rule(old.line))?.find((h) => Math.abs(h.index - old.index) <= 3);
    if (next) [old.index, old.proof] = [next.index, next.proof];
  }
  const changed = new Set(hits.map((h) => (h.step.appeared ? '+' : '-') + h.line.text));
  const drafts = new Map<string, Draft>();
  for (const { k, line, step, index, proof } of hits) {
    const server = broughtBy(sessions, all.get(k)!.present, step, kind, line, changed);
    let draft = drafts.get(index + '|' + server);
    if (!draft) drafts.set(index + '|' + server, (draft = draftAt([{ ...sighting(sessions, index, model), ...(server ? {} : { fromVersion: proof.from, toVersion: proof.to }) }], server)));
    (step.appeared ? draft.added : draft.removed).set(k, line);
    if (proof.sameVersion !== null) draft.sameVersion = draft.sameVersion || proof.sameVersion;
    if (step.appeared && !has(step.index - 1, line.item) && !has(step.index - 2, line.item)) draft.fresh.add(line.item);
    if (!step.appeared && !has(step.index, line.item) && !has(step.index + 1, line.item)) draft.gone.add(line.item);
  }
  return [...drafts.values()];
}

const servers = (s: Snapshot) => new Set(s.items.filter((i) => i.kind === 'mcp').map((i) => i.name));

/**
 * The MCP server a line belongs to: one the line names, or the section it came or went with, and
 * that was connected exactly when the line was there.
 */
function broughtBy(sessions: Snapshot[], present: boolean[], step: Step, kind: Kind, line: Line, changed: Set<string>): string | null {
  const s = sessions[step.appeared ? step.index : step.index - 1]!;
  const text = s.items.find((i) => i.kind === kind && i.name === line.item)?.text ?? '';
  const section = kind === 'prompt' ? text.split(/^(?=# )/m).find((part) => part.includes(line.text)) : undefined;
  const cameWhole = section?.startsWith('# ') && changed.has((step.appeared ? '+' : '-') + section.split('\n')[0]!.trim());
  for (const [, server] of (line.text + (cameWhole ? section : '')).matchAll(/mcp__([\w-]+?)__/g)) {
    let [same, other] = [0, 0];
    for (let i = step.from; i < step.to; i++) {
      if (!sessions[i]!.recorded.includes('mcp')) continue;
      if (servers(sessions[i]!).has(server!) === present[i]) same++;
      else other++;
    }
    const edge = (i: number) => servers(sessions[i]!).has(server!);
    if (edge(step.index) !== edge(step.index - 1) && other <= same * 0.1) return server!;
  }
  return null;
}

/** What must be equal for two sessions to be comparable. */
const setup = (s: Snapshot) => [s.model, s.mode.prompt, s.mode.tool].join('|');

interface Proof {
  /** One setup was seen both with and without the line. */
  sameSetup: boolean;
  /** One setup on one version was. A single session could be an exception, so it takes two on each side. */
  sameVersion: boolean | null;
  from: string | null;
  to: string | null;
}

function evidence(sessions: Snapshot[], present: boolean[], step: Step): Proof {
  const setups = new Set<string>();
  const [versions, later] = [new Map<string, number>(), new Map<string, number>()];
  const count = (of: Map<string, number>, s: Snapshot) => of.set(setup(s) + ' ' + s.version, (of.get(setup(s) + ' ' + s.version) ?? 0) + 1);
  const [before, after]: [string[], string[]] = [[], []];
  for (let i = step.from; i < step.index; i++) {
    if (present[i] === step.appeared) continue;
    const s = sessions[i]!;
    setups.add(setup(s));
    if (s.version) count(versions, s);
    if (s.version) before.push(s.version);
  }
  let sameSetup = false;
  for (let i = step.index; i < step.to; i++) {
    if (present[i] !== step.appeared) continue;
    const s = sessions[i]!;
    if (setups.has(setup(s))) sameSetup = true;
    if (s.version) after.push(s.version);
    if (s.version) count(later, s);
  }
  // Or nothing but that version ran around the change.
  const around = sessions.slice(Math.max(step.from, step.index - 3), Math.min(step.to, step.index + 3));
  const steady = around.length > 3 && around.every((s) => s.version && s.version === around[0]!.version);
  const sameVersion = steady || [...later].some(([k, n]) => n >= 2 && (versions.get(k) ?? 0) >= 2);
  if (sameVersion) return { sameSetup, sameVersion, from: null, to: null };
  // Two versions often run side by side for a while, so the neighbouring sessions may be out of order.
  const from = before.sort(compareVersions).at(-1) ?? null;
  const to = after.sort(compareVersions)[0] ?? null;
  if (from === null || to === null || compareVersions(from, to) >= 0) return { sameSetup, sameVersion: null, from: null, to: null };
  return { sameSetup, sameVersion, from, to };
}

/** Orders versions such as 2.1.9, 2.1.10, 0.155.0-alpha.16 and 0.155.0. */
export function compareVersions(a: string, b: string): number {
  const [[mainA, preA], [mainB, preB]] = [a, b].map((v) => [v.split('-')[0]!, v.split('-').slice(1).join('-')]) as [[string, string], [string, string]];
  const numeric = (x: string, y: string) => x.localeCompare(y, 'en', { numeric: true });
  return numeric(mainA, mainB) || (preA && preB ? numeric(preA, preB) : preA ? -1 : preB ? 1 : 0);
}

/** One release reaches each app and model at its own time. Those sightings are one change. */
function merge(drafts: Draft[]): Draft[] {
  const out: { draft: Draft; own: Sighting[] }[] = [];
  const when = (d: Draft) => d.seen[0]!.after;
  const size = (d: Draft) => d.added.size + d.removed.size;
  const rules = (lines: Map<string, Line>) => new Set([...lines.values()].map(rule));
  const join = (to: Draft, d: Draft) => {
    if (d.sameVersion !== null) to.sameVersion = to.sameVersion || d.sameVersion;
    for (const s of d.seen) if (!to.seen.some((o) => o.surface === s.surface && o.model === s.model && o.after === s.after)) to.seen.push(s);
  };
  for (const d of drafts.sort((a, b) => when(a) - when(b))) {
    const own = [...d.seen];
    const related = new Set<Draft>();
    for (const { draft: o } of out) {
      if (o.server !== d.server || when(d) - when(o) > 30 * DAY) continue;
      // The other wording of a rule.
      const [news, olds] = [rules(d.added), rules(d.removed)];
      if ([...rules(o.removed)].some((r) => news.has(r)) || [...rules(o.added)].some((r) => olds.has(r))) related.add(o);
      // The same lines, in another app or for another model: seen before, so only what is left is news.
      const shared = [...d.added.keys()].filter((k) => o.added.has(k)).length + [...d.removed.keys()].filter((k) => o.removed.has(k)).length;
      if (!shared || shared < Math.min(size(d), size(o)) / 2) continue;
      for (const k of o.added.keys()) d.added.delete(k);
      for (const k of o.removed.keys()) d.removed.delete(k);
      join(o, d);
      related.add(o);
    }
    if (!size(d)) continue;
    // The rest goes with what the same app got at the same time.
    const twin = out.find(({ draft: o, own: theirs }) =>
      o.server === d.server && own.some((a) => theirs.some((b) => {
        if (a.surface !== b.surface || Math.abs(a.after - b.after) >= 2 * DAY) return false;
        return related.has(o) || (a.toVersion !== null && a.toVersion === b.toVersion && !d.sameVersion && !o.sameVersion);
      })),
    );
    if (!twin) {
      out.push({ draft: d, own });
      continue;
    }
    for (const [k, l] of d.added) twin.draft.added.set(k, l);
    for (const [k, l] of d.removed) twin.draft.removed.set(k, l);
    join(twin.draft, d);
    for (const name of d.fresh) twin.draft.fresh.add(name);
    for (const name of d.gone) twin.draft.gone.add(name);
  }
  return out.map((o) => o.draft);
}

function promptTitle(added: Line[], removed: Line[]): string {
  if (added.length + removed.length > 60 && Math.min(added.length, removed.length) > 15) return `system prompt rewritten: ${added.length} new lines, ${removed.length} gone`;
  return gist(added, removed, true);
}

function toolTitle(d: Draft): string {
  const [added, removed] = [[...d.added.values()], [...d.removed.values()]];
  const touched = new Set([...added, ...removed].map((l) => l.item));
  const fresh = [...touched].filter((n) => d.fresh.has(n) && !d.gone.has(n));
  const gone = [...touched].filter((n) => d.gone.has(n) && !d.fresh.has(n));
  const edited = [...touched].filter((n) => !fresh.includes(n) && !gone.includes(n));
  if (edited.length === touched.size) return `edited ${names(edited)}, ${gist(added, removed)}`;
  // One new tool introduces itself in its first line.
  if (fresh.length === 1 && touched.size === 1 && /^[A-Z].* /.test(added[0]!.text)) return `new tool ${fresh[0]}: ${added[0]!.text}`;
  const part = (verb: string, list: string[]) => list.length && `${verb} ${names(list)}`;
  return [part(fresh.length === 1 ? 'new tool' : 'new tools', fresh), part('edited', edited), part('dropped', gone)].filter(Boolean).join(', ');
}

/**
 * Too little to list by default: a few words from a vendor, or an everyday edit to a file of yours.
 * Measured on all text that came or went, so a rule that was swapped for another isn't small.
 */
export function isSmall(c: Change): boolean {
  const size = (lines: Line[]) => tokens(lines.reduce((sum, l) => sum + l.text.length, 0));
  const most = Math.max(size(c.added), size(c.removed));
  if (c.kind === 'file') return c.title.startsWith('edited ') && most < 200;
  return (c.kind === 'prompt' || c.kind === 'tool') && most < 20;
}

export function names(list: string[], most = 3): string {
  return list.length <= most ? list.join(', ') : `${list.slice(0, most).join(', ')} and ${list.length - most} more`;
}

// ---------------------------------------------------------------- skills and MCP servers

function lists(agent: Agent, all: Snapshot[], kind: 'skill' | 'mcp'): Change[] {
  const drafts = new Map<string, { who: Who | null; draft: Draft }>();
  for (const sessions of groupBy(all.filter((s) => s.recorded.includes(kind)), (s) => s.surface).values()) {
    if (sessions.length < 4) continue;
    const times = sessions.map((s) => s.time);
    const items = new Map<string, { line: Line; who: Who | null; present: boolean[] }>();
    sessions.forEach((s, i) => {
      for (const item of s.items) {
        if (item.kind !== kind) continue;
        let entry = items.get(item.name);
        if (!entry) items.set(item.name, (entry = { line: { item: item.name, text: item.text }, who: item.who ?? (kind === 'mcp' ? 'you' : null), present: new Array(sessions.length).fill(false) }));
        entry.present[i] = true;
        entry.line = { item: item.name, text: item.text };
      }
    });
    for (const [name, { line, who, present }] of items) {
      for (const step of steps(present, 2, times)) {
        const s = sighting(sessions, step.index, null);
        // A server can bring a skill of its own name along. You connected it, whoever wrote the skill.
        const [before, after] = [servers(sessions[step.index - 1]!).has(name), servers(sessions[step.index]!).has(name)];
        const server = kind === 'skill' && before !== after && after === step.appeared ? name : null;
        const owner = server ? 'you' : who;
        // The same skill reaches each app on its own day; the first day counts.
        const at = `${owner}|${server}|${Math.floor(s.after / DAY)}`;
        let entry = drafts.get(at);
        if (!entry) drafts.set(at, (entry = { who: owner, draft: draftAt([], server) }));
        (step.appeared ? entry.draft.added : entry.draft.removed).set(name, line);
        if (!entry.draft.seen.some((o) => o.surface === s.surface && o.after === s.after)) entry.draft.seen.push(s);
      }
    }
  }
  const told = new Map<string, number>();
  const out: Change[] = [];
  const noun = kind === 'skill' ? 'skill' : 'MCP server';
  for (const { who, draft } of [...drafts.values()].sort((a, b) => a.draft.seen[0]!.after - b.draft.seen[0]!.after)) {
    const time = draft.seen[0]!.after;
    // Dropped in one app and new in another on the same day: moved, not changed.
    for (const name of [...draft.added.keys()]) if (draft.removed.delete(name)) draft.added.delete(name);
    const news = (lines: Map<string, Line>, sign: string) =>
      [...lines.values()].filter((l) => {
        const last = told.get(sign + l.item);
        told.set(sign + l.item, time);
        return last === undefined || time - last > 30 * DAY;
      });
    const added = news(draft.added, '+');
    const removed = news(draft.removed, '-');
    if (!added.length && !removed.length) continue;
    // "2 new skills: a, b", "dropped skill c"
    const part = (sign: string, lines: Line[]) => {
      const list = names(lines.map((l) => l.item.replace(/^anthropic-skills:/, '')));
      if (lines.length < 2) return lines.length && `${sign} ${noun} ${list}`;
      return `${sign === 'new' ? `${lines.length} new` : `${sign} ${lines.length}`} ${noun}s: ${list}`;
    };
    out.push(change(agent, who, kind, added, removed, null, draft.seen, [part('new', added), part('dropped', removed)].filter(Boolean).join(', '), draft.server));
  }
  return out;
}

// ---------------------------------------------------------------- CLAUDE.md, AGENTS.md

const short = (path: string, home: string) => (path === home || (path.startsWith(home) && /^[\\/]/.test(path.slice(home.length))) ? '~' + path.slice(home.length) : path);
/** The file and its folder are enough to know which one it is. */
const brief = (path: string) => path.split(/[\\/]/).slice(-2).join('/');
const base = (path: string) => path.split(/[\\/]/).at(-1) ?? path;

/** Files that started or stopped being loaded in a project. */
function fileSets(agent: Agent, all: Snapshot[], home: string): Change[] {
  const out: Change[] = [];
  for (const sessions of groupBy(all.filter((s) => s.recorded.includes('file')), (s) => s.project).values()) {
    const files = new Map<string, { text: string; present: boolean[] }>();
    sessions.forEach((s, i) => {
      for (const item of s.items) {
        if (item.kind !== 'file') continue;
        let entry = files.get(item.name);
        if (!entry) files.set(item.name, (entry = { text: item.text, present: new Array(sessions.length).fill(false) }));
        entry.present[i] = true;
      }
    });
    const drafts = new Map<number, { added: Line[]; removed: Line[] }>();
    for (const [path, { text, present }] of files) {
      for (const step of steps(present, 1)) {
        const d = drafts.get(step.index) ?? { added: [], removed: [] };
        drafts.set(step.index, d);
        (step.appeared ? d.added : d.removed).push({ item: short(path, home), text });
      }
    }
    for (const [index, d] of drafts) {
      const part = (sign: string, lines: Line[]) =>
        lines.length && `${sign} loads ${lines.length === 1 ? brief(lines[0]!.item) : `${lines.length} files: ${names([...new Set(lines.map((l) => base(l.item)))])}`}`;
      out.push(change(agent, 'you', 'file', d.added, d.removed, null, [sighting(sessions, index, null)], [part('now', d.added), part('no longer', d.removed)].filter(Boolean).join(', ')));
    }
  }
  return out;
}

/** Edits to a file, followed across every project that loads it. */
function fileEdits(agent: Agent, all: Snapshot[], home: string): Change[] {
  const out: Change[] = [];
  const versions = new Map<string, { session: Snapshot; text: string }[]>();
  for (const s of all) {
    for (const item of s.items) {
      if (item.kind !== 'file') continue;
      // Codex records the text without its path.
      const path = /[\\/]/.test(item.name) ? item.name : s.project + '/' + item.name;
      const list = versions.get(path);
      if (list) list.push({ session: s, text: item.text });
      else versions.set(path, [{ session: s, text: item.text }]);
    }
  }
  const done = new Set<string>();
  for (const [path, list] of versions) {
    for (let i = 1; i < list.length; i++) {
      const [a, b] = [list[i - 1]!, list[i]!];
      if (a.text === b.text) continue;
      const same = createHash('sha1').update(a.text + '\u0000' + b.text).digest('hex');
      if (done.has(same)) continue; // one global file, seen from several projects
      done.add(same);
      const item = short(path, home);
      const lines = (text: string) => text.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
      const [old, now] = [new Set(lines(a.text)), new Set(lines(b.text))];
      const added = [...now].filter((l) => !old.has(l)).map((text) => ({ item, text }));
      const removed = [...old].filter((l) => !now.has(l)).map((text) => ({ item, text }));
      if (!added.length && !removed.length) continue;
      out.push(change(agent, 'you', 'file', added, removed, null, [sighting([a.session, b.session], 1, null)], `edited ${brief(item)}, ${gist(added, removed, true)}`));
    }
  }
  return out;
}
