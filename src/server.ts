import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { findChanges, isSmall } from './changes.ts';
import { AGENTS } from './render.ts';
import { matcher } from './search.ts';
import { findSession, readTrace, settle, type Trace } from './trace.ts';
import { readWhole } from './readers/whole.ts';
import type { ReadResult, Snapshot } from './types.ts';
import { answer, REASONS, report, short, speaker } from './why.ts';

const FILES: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};

const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

/** The page asks for something every half a minute. Without that, nobody is looking anymore. */
const IDLE = 5 * 60_000;
/** The page draws every line. Past this a single output adds nothing but weight. */
const LONGEST = 60_000;

export interface Page {
  server: Server;
  url: string;
}

/**
 * Serves the page to this computer only.
 *
 * It shows private text, so other sites and other users of the machine are kept out: it listens on
 * the loopback address, answers only to its own name, and wants a key for all data. The address it
 * opens holds a code that works once.
 */
export function serve(read: (all: boolean) => ReadResult[], { home = homedir(), env = process.env, idle = IDLE }: { home?: string; env?: Record<string, string | undefined>; idle?: number } = {}): Promise<Page> {
  const key = randomBytes(24).toString('base64url');
  let code: string | null = randomBytes(24).toString('base64url');
  let snapshots: Snapshot[] | null = null;
  const everything = () => (snapshots ??= read(true).flatMap((r) => r.snapshots).sort((a, b) => b.time - a.time));
  let last: { id: string; stamp: number; trace: Trace } | null = null;

  const trace = (id?: string): Trace | null => {
    const path = findSession(id, null, { home, env });
    if (path) {
      const stamp = statSync(path).mtimeMs;
      if (last?.id !== path || last.stamp !== stamp) {
        const found = readTrace(path, { home, env });
        if (found) last = { id: path, stamp, trace: found };
        else return null;
      }
      return last!.trace;
    }
    const s = id === undefined ? undefined : everything().find((o) => o.session === id);
    if (!s) return null;
    return readWhole(s, home, env);
  };

  const api: Record<string, (body: any) => unknown> = {
    '/api/ping': () => ({}),
    '/api/sessions': () => everything().filter((s) => s.session).map((s) => ({ id: s.session, agent: AGENTS[s.agent], project: short(s.project, home), time: s.time })),
    '/api/trace': ({ session }) => {
      const t = trace(typeof session === 'string' ? session : undefined);
      if (!t) return null;
      if (snapshots) settle(t, snapshots);
      return {
        ...t,
        agent: AGENTS[t.agent],
        project: short(t.project, home),
        pieces: t.pieces.map((p) => ({ ...p, text: p.text.slice(0, LONGEST), name: p.path ? short(p.path, home) : p.name, speaker: speaker(p.origin, p.who, t.agent) })),
      };
    },
    '/api/why': ({ session, words }) => {
      const list = (Array.isArray(words) ? words : []).filter((w): w is string => typeof w === 'string' && w.trim() !== '').slice(0, 12);
      const t = trace(typeof session === 'string' ? session : undefined);
      if (!t || !list.length) return null;
      const found = answer(t, list, everything(), home, env);
      const tests = list.map(matcher);
      const at = new Map(t.pieces.map((p, i) => [p, i]));
      return {
        groups: found.groups.map((g) => ({ speaker: speaker(g.origin, g.who, t.agent), who: g.who, total: g.total, hits: g.hits.map((h) => ({ piece: at.get(h.piece), line: h.line, text: h.text, place: h.place, since: h.since, still: h.piece.still })) })),
        untold: found.untold.map((u) => ({ ...u, path: short(u.path, home), why: REASONS[u.why] })),
        marks: t.pieces.flatMap((p, i) => p.text.slice(0, LONGEST).split('\n').flatMap((l, n) => (tests.some((test) => test.test(l)) ? [[i, n + 1]] : []))).slice(0, 5000),
        text: report(t, found, { color: false, wrap: false, width: 120 }, home),
      };
    },
    '/api/changes': () =>
      findChanges(everything(), home).filter((c) => !isSmall(c)).slice(0, 150).map((c) => ({
        id: c.id, time: c.time, agent: AGENTS[c.agent], who: c.who, title: c.title, tokens: c.tokens, sameVersion: c.sameVersion,
        version: c.seen.find((s) => s.toVersion)?.toVersion ?? null,
        added: c.added.slice(0, 60).map((l) => l.text.slice(0, 1500)), removed: c.removed.slice(0, 60).map((l) => l.text.slice(0, 1500)),
      })),
  };

  let port = 0;
  const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const send = (res: ServerResponse, status: number, type: string, body: string | Buffer) => res.writeHead(status, { ...HEADERS, 'Content-Type': type + '; charset=utf-8' }).end(body);
  const json = (res: ServerResponse, status: number, value: unknown) => send(res, status, 'application/json', JSON.stringify(value));

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    // A page elsewhere can point its own name at this address, but it can't fake this header.
    if (req.headers.host !== `127.0.0.1:${port}`) return json(res, 403, { error: 'wrong host' });
    const path = (req.url ?? '/').split('?')[0]!;
    const known = FILES[path];
    if (req.method === 'GET' && known) return send(res, 200, known[1], readFileSync(new URL('./page/' + known[0], import.meta.url)));
    if (req.method !== 'POST') return json(res, 404, { error: 'not found' });
    if (req.headers.origin !== undefined && req.headers.origin !== `http://127.0.0.1:${port}`) return json(res, 403, { error: 'wrong origin' });
    let body = '';
    for await (const chunk of req) if ((body += chunk).length > 10_000) return json(res, 413, { error: 'too long' });
    const input = body ? JSON.parse(body) : {};
    if (path === '/api/login') {
      if (code === null || !same(String(input?.code ?? ''), code)) return json(res, 403, { error: 'used' });
      code = null;
      server.emit('opened');
      return json(res, 200, { key });
    }
    if (!same(String(req.headers['x-key'] ?? ''), key)) return json(res, 403, { error: 'no key' });
    const run = Object.hasOwn(api, path) ? api[path] : undefined;
    return run ? json(res, 200, run(input ?? {})) : json(res, 404, { error: 'not found' });
  };

  let seen = Date.now();
  const server = createServer((req, res) => {
    seen = Date.now();
    handle(req, res).catch((e) => (res.headersSent ? res.end() : json(res, e instanceof SyntaxError ? 400 : 500, { error: e instanceof Error ? e.message : String(e) })));
  });
  const watch = setInterval(() => {
    if (Date.now() - seen < idle) return;
    server.close();
    server.closeAllConnections();
  }, Math.min(idle, 15_000));
  server.on('close', () => clearInterval(watch));
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      port = (server.address() as AddressInfo).port;
      resolve({ server, url: `http://127.0.0.1:${port}/#code=${code}` });
    });
  });
}

/**
 * Opens an address in the default browser. The code in it is never part of a command: on macOS and
 * Linux every user of the computer can see those. Returns what to do when the page has been opened.
 */
export function browse(url: string): () => void {
  const run = (command: string, args: string[], input?: string) => {
    const child = spawn(command, args, { stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'ignore'], detached: true });
    child.on('error', () => {}); // no browser here; the address is printed as well
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
    child.unref();
  };
  if (process.platform === 'win32') run('rundll32', ['url.dll,FileProtocolHandler', url]);
  else if (process.platform === 'darwin') run('osascript', ['-'], `open location ${JSON.stringify(url)}`);
  else {
    // A file only you can read sends the browser on.
    const dir = mkdtempSync(join(tmpdir(), 'open-told-'));
    const path = join(dir, 'open.html');
    writeFileSync(path, `<!doctype html><meta http-equiv="refresh" content="0;url=${url.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`, { mode: 0o600 });
    run('xdg-open', [path]);
    return () => rmSync(dir, { recursive: true, force: true });
  }
  return () => {};
}
