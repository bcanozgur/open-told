import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { readers } from '../src/readers/index.ts';
import { opensImmutable } from '../src/sqlite.ts';
import type { Snapshot } from '../src/types.ts';
import { antigravityConversation, claudeSession, codexSession, listing, opencodeDatabase, put, START, tempHome } from './fixtures.ts';

const names = (s: Snapshot, kind: string) => s.items.filter((i) => i.kind === kind).map((i) => i.name);
const item = (s: Snapshot, name: string) => s.items.find((i) => i.name === name);

test('Claude Code: prompt, tools, files, skills and MCP servers of a session', (t) => {
  const home = tempHome(t);
  mkdirSync(join(home, '.claude', 'skills', 'mine'), { recursive: true });
  claudeSession(home, {
    id: 'a',
    time: START,
    prompt: 'Be careful.',
    tools: [
      { name: 'Bash', description: 'Runs a command.', input_schema: { properties: { command: { type: 'string' } } } },
      { name: 'mcp__files__read', description: 'Reads.' },
    ],
    files: [{ path: '/work/CLAUDE.md', content: 'Use tabs.' }, { path: '/notes/MEMORY.md', type: 'AutoMem', content: 'x' }],
    skills: { mine: 'My skill.', 'plugin:tool': 'From a plugin.', loop: 'Built in.', 'anthropic-skills:docs': 'Theirs.', 'anthropic-skills:ours': 'Mine, uploaded.', 'anthropic-skills:gone': 'No longer there.' },
    servers: ['files', 'claude.ai Some Docs'],
  });
  put(join(home, '.claude', 'skills', 'synced', 'x', 'manifest.json'), JSON.stringify({ skills: [{ name: 'docs', source: 'anthropic-example' }, { name: 'ours', creatorType: 'user' }] }));
  const before = listing(home);
  const { snapshots, unreadable } = readers['claude-code']({ home, env: {} });
  assert.equal(unreadable, 0);
  assert.equal(snapshots.length, 1);
  const s = snapshots[0]!;
  assert.deepEqual([s.surface, s.version, s.model, s.time], ['cli', '2.1.300', 'model-a', START]);
  assert.equal(item(s, 'system prompt')!.text.trim(), 'Be careful.');
  assert.deepEqual(names(s, 'tool'), ['Bash']);
  assert.deepEqual(names(s, 'mcp'), ['files', 'claude_ai_Some_Docs']);
  assert.deepEqual(names(s, 'file'), ['/work/CLAUDE.md']);
  const owners = s.items.filter((i) => i.kind === 'skill').map((i) => [i.name, i.who]);
  assert.deepEqual(owners, [['mine', 'you'], ['plugin:tool', 'you'], ['loop', 'them'], ['anthropic-skills:docs', 'them'], ['anthropic-skills:ours', 'you'], ['anthropic-skills:gone', undefined]]);
  assert.ok(!JSON.stringify(s).includes('must never show up'));
  assert.deepEqual(listing(home), before);
});

test('Claude Code: forks count once, subagents and broken files do not count', (t) => {
  const home = tempHome(t);
  claudeSession(home, { id: 'a', time: START, prompt: 'Be careful.' });
  claudeSession(home, { id: 'fork-of-a', time: START, prompt: 'Be careful.' });
  claudeSession(home, { id: 'agent-1', time: START + 1, prompt: 'You are a subagent.' });
  put(join(home, '.claude', 'projects', 'p', 'broken.jsonl'), '{"type":"api-request", nonsense\n\u0000\n');
  assert.equal(readers['claude-code']({ home, env: {} }).snapshots.length, 1);
});

test('Claude Code: a skill that is gone from disk and from the newest sessions has no known owner', (t) => {
  const home = tempHome(t);
  for (let i = 0; i < 6; i++) claudeSession(home, { id: 's' + i, time: START + i, prompt: 'Be careful.', skills: i < 2 ? { loop: 'Built in.', deleted: 'Was mine.' } : { loop: 'Built in.' } });
  const first = readers['claude-code']({ home, env: {} }).snapshots.find((s) => s.time === START)!;
  assert.deepEqual([item(first, 'loop')!.who, item(first, 'deleted')!.who], ['them', undefined]);
});

test('Claude Code: servers count as unknown, not as none, when the record does not list them', (t) => {
  const home = tempHome(t);
  claudeSession(home, { id: 'a', time: START, prompt: 'Be careful.', tools: [{ name: 'mcp__files__read', description: 'Reads.' }] });
  assert.ok(!readers['claude-code']({ home, env: {} }).snapshots[0]!.recorded.includes('mcp'));
});

test('Codex: plain and compressed sessions read the same, up to the first answer', (t) => {
  const home = tempHome(t);
  const skillsBody = '- `r0` = `/home/me/.codex/skills/.system`\n- `r1` = `/home/me/.agents/skills`\n- imagegen: Makes images. (file: r0/imagegen/SKILL.md)\n- mine: My skill. (file: r1/mine/SKILL.md)';
  const long = 'You are careful.\n' + 'A rule. '.repeat(1000);
  codexSession(home, { id: 'a', time: START, prompt: long, agentsMd: 'Use tabs.', skillsBody });
  codexSession(home, { id: 'b', time: START, prompt: long, agentsMd: 'Use tabs.', skillsBody, packed: true });
  codexSession(home, { id: 'c', time: START, prompt: 'You review.', source: { subagent: 'review' } });
  const before = listing(home);
  const { snapshots, unreadable } = readers.codex({ home, env: {} });
  assert.equal(unreadable, 0);
  assert.equal(snapshots.length, 2);
  assert.deepEqual(snapshots.map((s) => s.session), ['a', 'b']);
  assert.deepEqual({ ...snapshots[0], session: '', record: '' }, { ...snapshots[1], session: '', record: '' });
  const s = snapshots[0]!;
  assert.equal(item(s, 'system prompt')!.text, long);
  assert.equal(item(s, 'AGENTS.md')!.text, 'Use tabs.');
  assert.deepEqual(s.items.filter((i) => i.kind === 'skill').map((i) => [i.name, i.text, i.who]), [['imagegen', 'Makes images.', 'them'], ['mine', 'My skill.', 'you']]);
  assert.deepEqual(listing(home), before);
});

test('Antigravity: sections of the newest call, and no side files next to the database', (t) => {
  const home = tempHome(t);
  const prompt = '<identity>\nYou are careful.\n</identity>\n<skills>\n- mine (/home/me/skills/mine/SKILL.md): My skill.\n- theme (/app/builtin/theme/SKILL.md): Built in.\n</skills>\n<user_rules>\nUse tabs.\n</user_rules>\n';
  antigravityConversation(home, { id: 'a', time: START, prompt, tools: [['run_command', 'Runs.', { properties: { cmd: { type: 'string' } } }]] });
  antigravityConversation(home, { id: 'subagent', time: START, prompt: 'You search files.' });
  put(join(home, '.gemini', 'antigravity-cli', 'conversations', 'broken.db'), 'not a database');
  const before = listing(home);
  const { snapshots, unreadable } = readers.antigravity({ home, env: {} });
  assert.equal(unreadable, 1);
  assert.equal(snapshots.length, 1);
  const s = snapshots[0]!;
  assert.deepEqual([s.surface, s.model, s.time], ['cli', 'model-c', START]);
  assert.equal(item(s, 'identity')!.text.trim(), 'You are careful.');
  assert.deepEqual([item(s, 'mine')!.who, item(s, 'theme')!.who], ['you', 'them']);
  assert.equal(item(s, 'user rules')!.kind, 'file');
  assert.equal(item(s, 'run_command')!.text, 'Runs.\ncmd.type: string');
  assert.deepEqual(listing(home), before);
});

test('OpenCode: both shapes of its tool list, while it runs and after', (t) => {
  const home = tempHome(t);
  const parts = {
    'core/instructions': [{ path: '/work/AGENTS.md', content: 'Use tabs.' }],
    'core/skill-guidance': [{ name: 'mine', description: 'My skill.' }, { name: 'report', description: 'Built in.' }],
    'core/date': 'today',
  };
  mkdirSync(join(home, '.claude', 'skills', 'mine'), { recursive: true });
  const entries = [{ path: 'opencode.read', line: 'read(path)' }, { path: 'files-0123456789abcdef.open', line: 'open(path)' }];
  const db = opencodeDatabase(home, [
    { id: 'a', time: START, version: '2.4.3', parts: { ...parts, 'core/codemode': { namespaces: [{ entries }] } } },
    { id: 'b', time: START + 1, version: '2.6.4', parts: { ...parts, 'core/codemode': { blocks: entries.map((e) => ({ _tag: 'tool', path: e.path.split('.'), text: e.line })) } } },
    { id: 'child', parent: 'a', time: START, version: '2.4.3', parts },
  ]);
  const read = () => readers.opencode({ home, env: {} });
  const open = read();
  assert.equal(open.snapshots.length, 2);
  for (const s of open.snapshots) {
    assert.deepEqual([names(s, 'file'), names(s, 'skill'), names(s, 'tool'), names(s, 'mcp')], [['/work/AGENTS.md'], ['mine', 'report'], ['opencode.read'], ['files']]);
    assert.deepEqual([item(s, 'mine')!.who, item(s, 'report')!.who], ['you', 'them']);
  }
  db.close();
  const before = listing(home);
  const closed = read();
  // It also holds credentials, so an old Node gets a note instead of a copy.
  if (opensImmutable()) assert.deepEqual(closed.snapshots, open.snapshots);
  else assert.match(closed.note!, /22\.15/);
  assert.deepEqual(listing(home), before);
});

test('an agent that was never used is simply empty', (t) => {
  const home = tempHome(t);
  for (const read of Object.values(readers)) assert.deepEqual(read({ home, env: {} }).snapshots, []);
  assert.deepEqual(listing(home), []);
});
