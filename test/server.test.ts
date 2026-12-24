import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test, type TestContext } from 'node:test';
import { readers } from '../src/readers/index.ts';
import { serve } from '../src/server.ts';
import { claudeRecord, codexSession, START, tempHome, typed } from './fixtures.ts';

const RULE = 'Never push to main without asking me first, not even for a typo.';

async function page(t: TestContext) {
  const home = tempHome(t);
  claudeRecord(home, { id: 'a', files: [{ path: '/work/CLAUDE.md', content: RULE }], steps: [{ at: 0, records: [typed('hi')], sent: { role: 'user', blocks: [RULE, 'hi'] } }] });
  codexSession(home, { id: 'c', time: START, prompt: 'Be brief.', agentsMd: 'Push often.' });
  const { server, url } = await serve(() => [readers['claude-code']({ home, env: {} }), readers.codex({ home, env: {} })], { home, env: {} });
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const [base, code] = [new URL(url).origin, new URL(url).hash.replace('#code=', '')];
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, { method: 'POST', body: JSON.stringify(body), headers });
    return { status: r.status, body: (await r.json()) as any };
  };
  const { key } = (await post('/api/login', { code })).body;
  return { base, code, post, ask: (path: string, body: unknown = {}) => post(path, body, { 'X-Key': key }) };
}

test('the page answers who told it', async (t) => {
  const { ask } = await page(t);
  const trace = (await ask('/api/trace')).body;
  assert.deepEqual([trace.session, trace.agent, trace.whole], ['a', 'Claude Code', true]);
  const found = (await ask('/api/why', { session: 'a', words: ['push'] })).body;
  assert.deepEqual([found.groups.length, found.groups[0].speaker, found.groups[0].hits[0].text], [1, 'You, in a file it loads', RULE]);
  assert.equal(trace.pieces[found.marks[0][0]].text, RULE);
  assert.match(found.text, /Never push to main/);
  assert.deepEqual((await ask('/api/sessions')).body.map((s: any) => s.id).sort(), ['a', 'c']);
  const codex = (await ask('/api/why', { session: 'c', words: ['push'] })).body;
  assert.equal(codex.groups[0].hits[0].text, 'Push often.');
  assert.deepEqual((await ask('/api/changes')).body, []);
  assert.equal((await ask('/api/trace', { session: 'nope' })).body, null);
});

test('nobody else gets the text', async (t) => {
  const { base, code, post, ask } = await page(t);
  assert.equal((await post('/api/trace', {})).status, 403);
  assert.equal((await post('/api/trace', {}, { 'X-Key': 'x'.repeat(32) })).status, 403);
  assert.equal((await post('/api/login', { code })).status, 403, 'the code works once');
  assert.equal((await post('/api/trace', {}, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await ask('/api/constructor')).status, 404);
  assert.equal((await fetch(base + '/../package.json')).status, 404);
  assert.equal((await fetch(base + '/api/trace')).status, 404);
  // Another name that resolves to this computer.
  const status = await new Promise((resolve) => request(base + '/', { headers: { Host: 'evil.example' } }, (r) => resolve(r.resume().statusCode)).end());
  assert.equal(status, 403);
  const html = await fetch(base + '/');
  assert.match(html.headers.get('content-security-policy')!, /default-src 'none'; script-src 'self'/);
  assert.ok(!(await html.text()).includes('Never push'));
});

test('the page closes when nobody looks at it', async (t) => {
  const home = tempHome(t);
  const { server } = await serve(() => [], { home, env: {}, idle: 50 });
  await new Promise((resolve) => server.on('close', resolve));
});
