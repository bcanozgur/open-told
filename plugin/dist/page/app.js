const $ = (id) => document.getElementById(id);
/** Text from sessions is never parsed as HTML: it is only ever set as text. */
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
};
const number = (n) => n.toLocaleString('en-US');
const day = (time) => new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const clock = (time) => new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const countWords = (text) => text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu)?.length ?? 0;
const sum = (list, of) => list.reduce((n, x) => n + of(x), 0);
const cls = (who) => 'who-' + (who ?? 'unknown');

const start = new URLSearchParams(location.hash.slice(1));
history.replaceState(null, '', location.pathname);
let key = sessionStorage.getItem('key');
let trace = null;
let marks = [];
let rows = [];
let query = [];
let asked = 0;

async function call(path, body = {}) {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Key': key ?? '' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

function failed(e) {
  const gone = e instanceof TypeError || e.message === 'no key' || e.message === 'used';
  $('claim').textContent = gone ? 'This page has closed.' : 'Something went wrong.';
  $('about').textContent = gone ? 'It only lives while you use it. Run open-told or /told again to get a new one.' : e.message;
}

// ---------------------------------------------------------------- the session

async function load(session) {
  trace = await call('/api/trace', session ? { session } : {});
  marks = [];
  $('ask').hidden = !trace;
  document.querySelector('.split').hidden = !trace;
  if (!trace) {
    $('claim').textContent = 'No session to show yet.';
    $('about').textContent = 'Start Claude Code, Codex, Antigravity or OpenCode, send a message, then open this page again.';
    return;
  }
  for (const p of trace.pieces) p.words = countWords(p.text);
  const typed = trace.pieces.filter((p) => p.origin === 'chat' && !p.text.startsWith('<command-'));
  const read = sum(trace.pieces.filter((p) => p.origin === 'seen'), (p) => p.words);
  const told = sum(trace.pieces.filter((p) => p.origin !== 'seen' && p.origin !== 'chat'), (p) => p.words);
  const yours = sum(typed, (p) => p.words);
  $('claim').replaceChildren(
    ...(trace.whole
      ? ['You typed ', el('b', { className: 'you', textContent: `${number(yours)} ${yours === 1 ? 'word' : 'words'}` }), `. Your agent was told ${number(told)} more.`]
      : [`Before your first message, your agent was told ${number(told)} words.`]),
  );
  $('about').textContent = [
    trace.agent + (trace.version ? ' ' + trace.version : ''), trace.project, `${day(trace.start)}, ${clock(trace.start)}`,
    trace.whole ? `it also read ${number(read)} words of files and output` : 'its records only show the start of a session',
    !trace.pieces.some((p) => p.origin === 'prompt') && 'the agent’s own instructions are not in its records',
  ].filter(Boolean).join(' · ');
  // What it read is often a hundred times the rest and would flatten it.
  rows = trace.pieces.flatMap((p, piece) => (p.origin === 'seen' ? [] : p.text.split('\n').flatMap((l, i) => (l.trim() ? [{ piece, line: i + 1, length: l.trim().length, who: p.who }] : []))));
  draw();
  if (query.length) await ask(query);
  else ledger();
}

function ledger() {
  const groups = Map.groupBy ? Map.groupBy(trace.pieces, (p) => p.speaker) : trace.pieces.reduce((m, p) => m.set(p.speaker, [...(m.get(p.speaker) ?? []), p]), new Map());
  const sorted = [...groups].map(([speaker, pieces]) => ({ speaker, pieces, words: sum(pieces, (p) => p.words), seen: pieces[0].origin === 'seen' })).sort((a, b) => a.seen - b.seen || b.words - a.words);
  $('side').replaceChildren(
    el('div', { className: 'head' }, el('h2', { textContent: 'Everyone who talked to your agent' })),
    el('ul', { className: 'ledger' }, ...sorted.map(({ speaker, pieces, words }) =>
      el('li', {}, el('details', {},
        el('summary', {}, el('span', { className: 'swatch ' + cls(pieces[0].who) }), el('span', { textContent: speaker }), el('span', { className: 'count', textContent: `${number(words)} words` })),
        el('ul', { className: 'pieces' }, ...[...pieces].sort((a, b) => b.words - a.words).slice(0, 200).map((p) =>
          el('li', {}, el('button', { type: 'button', className: 'link', textContent: p.origin === 'chat' ? p.text.replace(/\s+/g, ' ').slice(0, 90) : p.name, onclick: () => read(p) }), el('span', { className: 'count', textContent: number(p.words) })))))))),
  );
}

// ---------------------------------------------------------------- the question

const split = (value) => (value.includes(',') ? value.split(',') : value.split(/\s+/)).map((w) => w.trim()).filter(Boolean).slice(0, 12);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function highlighted(text) {
  const test = new RegExp(`(?<![\\p{L}\\p{N}_])(${query.map((w) => w.split(/\s+/).map(escapeRe).join('\\s+')).join('|')})`, 'giu');
  return text.split(test).map((part, i) => (i % 2 ? el('mark', { textContent: part }) : part));
}

function turn(speaker, who, note, quotes, extra = '') {
  return el('article', { className: 'turn ' + extra }, el('div', {}, el('h3', { className: cls(who), textContent: speaker }), note && el('p', { className: 'quiet', textContent: note })), el('div', {}, ...quotes));
}

async function ask(words) {
  query = words;
  $('words').value = words.length > 1 ? words.join(', ') : (words[0] ?? '');
  if (!words.length) {
    marks = [];
    draw();
    return ledger();
  }
  const mine = ++asked;
  $('side').replaceChildren(el('p', { className: 'quiet', textContent: 'Looking through every line…' }));
  const found = await call('/api/why', { session: trace.session, words });
  if (mine !== asked) return; // a newer question is on its way
  marks = found.marks;
  draw();
  const quote = (h) => {
    const p = trace.pieces[h.piece];
    return el('blockquote', { className: 'quote' }, el('p', {}, ...highlighted(h.text)),
      el('footer', {}, el('button', { type: 'button', className: 'link', textContent: h.place, onclick: () => read(p, h.line) }), ...[h.since, !h.still && 'no longer in context'].filter(Boolean).map((t) => ' · ' + t)));
  };
  const total = sum(found.groups, (g) => g.total);
  const copy = el('button', { type: 'button', textContent: 'Copy the evidence', onclick: async () => {
    await navigator.clipboard.writeText(found.text);
    copy.textContent = 'Copied';
    setTimeout(() => (copy.textContent = 'Copy the evidence'), 1600);
  } });
  $('side').replaceChildren(
    el('div', { className: 'head' }, el('h2', { textContent: total ? `${number(total)} ${total === 1 ? 'line' : 'lines'} from ${found.groups.length} ${found.groups.length === 1 ? 'source' : 'sources'}` : 'Nobody told it.' }), total > 0 && copy),
    ...(total ? [] : [el('p', { className: 'quiet', textContent: 'No line it was given has any of these words. The rule may be worded differently, so try others before you rely on this.' })]),
    ...found.groups.map((g) => turn(g.speaker, g.who, g.total > g.hits.length ? `${g.hits.length} of ${number(g.total)}` : '', g.hits.map(quote))),
    ...(found.untold.length ? [turn('Your files, but it never got this', 'you', '', found.untold.map((u) => el('blockquote', { className: 'quote' }, el('p', {}, ...highlighted(u.text)), el('footer', { textContent: `${u.path}:${u.line} · ${u.why}` }))), 'lost')] : []),
  );
}

// ---------------------------------------------------------------- the core

function draw() {
  const canvas = $('core');
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !rows.length) return;
  const scale = devicePixelRatio || 1;
  [canvas.width, canvas.height] = [Math.round(width * scale), Math.round(height * scale)];
  const g = canvas.getContext('2d');
  g.scale(scale, scale);
  const style = getComputedStyle(document.documentElement);
  const color = (who) => style.getPropertyValue('--' + (who ?? 'unknown')).trim();
  const step = height / rows.length;
  const thick = Math.min(step >= 2 ? step - 1 : step, 6);
  const lit = new Set(marks.map(([p, l]) => p + ':' + l));
  g.globalAlpha = lit.size ? 0.22 : 1;
  // Several lines can share a pixel. The longest of each speaker is what shows.
  rows.forEach((r, i) => {
    g.fillStyle = color(r.who);
    g.fillRect(0, i * step, width * Math.min(1, 0.12 + Math.sqrt(r.length) / 22), Math.max(thick, 0.5));
  });
  g.globalAlpha = 1;
  rows.forEach((r, i) => {
    if (!lit.has(r.piece + ':' + r.line)) return;
    g.fillStyle = color(r.who);
    g.fillRect(0, i * step - 1, width, Math.max(thick, 3));
  });
}

const rowAt = (e) => {
  const box = $('core').getBoundingClientRect();
  return rows[Math.max(0, Math.min(rows.length - 1, Math.floor(((e.clientY - box.top) / box.height) * rows.length)))];
};
$('core').addEventListener('mousemove', (e) => {
  const p = trace?.pieces[rowAt(e)?.piece];
  if (p) $('tip').textContent = `${p.speaker}: ${p.name}`;
});
$('core').addEventListener('mouseleave', () => ($('tip').textContent = ''));
$('core').addEventListener('click', (e) => {
  const r = rowAt(e);
  if (r) read(trace.pieces[r.piece], r.line);
});
new ResizeObserver(draw).observe($('core'));
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', draw);

function read(piece, line) {
  $('reader-title').textContent = piece.name;
  $('reader-about').textContent = `${piece.speaker} · ${number(piece.words)} words${piece.still ? '' : ' · no longer in context'}`;
  const lines = piece.text.split('\n').map((text, i) => el('div', { textContent: text, className: i + 1 === line ? 'here' : '' }));
  $('reader-text').replaceChildren(...lines);
  $('reader').showModal();
  if (line) lines[line - 1]?.scrollIntoView({ block: 'center' });
  else $('reader-text').scrollTop = 0;
}
$('close').onclick = () => $('reader').close();
$('reader').onclick = (e) => e.target === $('reader') && $('reader').close();

// ---------------------------------------------------------------- what changed

let changes = null;
async function showChanges(who = '') {
  changes ??= await call('/api/changes');
  for (const b of document.querySelectorAll('.filter button')) b.setAttribute('aria-pressed', String(b.dataset.who === who));
  const list = changes.filter((c) => !who || c.who === who);
  const nodes = [];
  list.forEach((c, i) => {
    if (day(c.time) !== (list[i - 1] && day(list[i - 1].time))) nodes.push(el('h2', { className: 'day', textContent: day(c.time) }));
    const size = c.tokens ? `${c.tokens > 0 ? '+' : '−'}${number(Math.abs(c.tokens))} tokens` : '';
    const version = c.sameVersion ? 'It arrived without a new version: from the vendor’s server, or from a setting or plan that changed on your side.' : c.version ? `First seen in ${c.version}.` : '';
    nodes.push(el('details', { className: 'change' },
      el('summary', {}, el('span', { className: 'by ' + cls(c.who), textContent: c.who === 'them' ? c.agent : c.who === 'you' ? 'You' : 'Unknown' }), el('span', { textContent: c.title }), el('span', { className: 'count', textContent: size })),
      el('div', { className: 'body' }, el('p', { className: 'quiet', textContent: `${c.agent}. ${version}` }),
        ...c.removed.map((t) => el('p', { className: 'gone', textContent: t })), ...c.added.map((t) => el('p', { textContent: t })))));
  });
  $('log').replaceChildren(...(nodes.length ? nodes : [el('p', { className: 'quiet', textContent: 'No changes found yet. A change shows up once a few sessions have it.' })]));
}
for (const b of document.querySelectorAll('.filter button')) b.onclick = () => showChanges(b.dataset.who).catch(failed);

function view(name) {
  for (const v of ['told', 'changes']) {
    $(v).hidden = v !== name;
    $('tab-' + v).setAttribute('aria-pressed', String(v === name));
  }
  if (name === 'changes') setTimeout(() => showChanges().catch((e) => $('log').replaceChildren(el('p', { textContent: e.message }))), 30);
  else draw();
}
$('tab-told').onclick = () => view('told');
$('tab-changes').onclick = () => view('changes');

// ---------------------------------------------------------------- start

$('ask').onsubmit = (e) => {
  e.preventDefault();
  ask(split($('words').value)).catch(failed);
};
$('words').addEventListener('search', () => !$('words').value && trace && ask([]).catch(failed));
$('tries').append(...['commit', 'test', 'comment', 'ask', 'emoji'].map((w) => el('button', { type: 'button', textContent: w, onclick: () => ask([w]).catch(failed) })));

async function sessions() {
  const list = await call('/api/sessions');
  const select = $('session');
  if (trace && !list.some((s) => s.id === trace.session)) list.unshift({ id: trace.session, agent: trace.agent, project: trace.project, time: trace.start });
  select.replaceChildren(...list.map((s) => el('option', { value: s.id, textContent: `${s.project.split(/[\\/]/).at(-1) || s.agent} · ${day(s.time)}, ${clock(s.time)} · ${s.agent}` })));
  if (trace) select.value = trace.session;
  select.disabled = false;
  select.onchange = () => {
    view('told');
    load(select.value).catch(failed);
  };
}

try {
  if (start.get('code')) {
    ({ key } = await call('/api/login', { code: start.get('code') }));
    sessionStorage.setItem('key', key);
  }
  query = split(start.get('q') ?? '');
  await load(start.get('session') ?? undefined);
  setInterval(() => call('/api/ping').catch(() => {}), 30_000);
  await sessions();
  // With the other sessions read, more skills have a known owner.
  if (trace && !query.length) {
    const { pieces } = await call('/api/trace', { session: trace.session });
    if (pieces.length === trace.pieces.length) {
      pieces.forEach((p, i) => Object.assign(trace.pieces[i], { who: p.who, speaker: p.speaker }));
      for (const r of rows) r.who = trace.pieces[r.piece].who;
      draw();
      if (!query.length && !document.querySelector('.ledger details[open]')) ledger();
    }
  }
} catch (e) {
  failed(e);
}
