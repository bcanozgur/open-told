import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { readFileSync, statSync, utimesSync } from 'node:fs';
import { readCodexTrace } from '../src/readers/codex-trace.ts';
import { pathToFileURL } from 'node:url';
import { readers } from '../src/readers/index.ts';
import { readWhole } from '../src/readers/whole.ts';
import { lineOnDisk, untold } from '../src/evidence.ts';
import { findSession, readTrace, settle, traceOf, type Trace } from '../src/trace.ts';
import { antigravityConversation, called, claudeRecord, listing, opencodeDatabase, pb, prompt, put, snapshot, START, tempHome, typed } from './fixtures.ts';

const RULE = 'Never push to main without asking me first, not even for a typo.';
const read = (home: string, id = 'a', beforeLastMessage = false) => readTrace(findSession(id, null, { home, env: {} })!, { home, env: {}, beforeLastMessage })!;
const who = (t: Trace, text: string) => t.pieces.filter((p) => p.text.includes(text)).map((p) => [p.origin, p.who, p.name]);

test('each text in a request goes to the one who wrote it', (t) => {
  const home = tempHome(t);
  const path = join(home, '.claude', 'CLAUDE.md');
  claudeRecord(home, {
    id: 'a',
    prompt: 'Mind the vendor rule.',
    tools: [{ name: 'Bash', description: 'Runs a command.' }, { name: 'mcp__files__read', description: 'Reads a file for you.' }, { name: 'mcp__files__later', description: '' }],
    files: [{ path, content: RULE }, { path: '/notes/MEMORY.md', type: 'AutoMem', content: 'The user likes short answers and dislikes long explanations.' }],
    steps: [
      {
        at: 0,
        records: [
          typed('ok'),
          { type: 'attachment', attachment: { type: 'mcp_instructions_delta', addedNames: ['files'], addedBlocks: ['## files\nAlways list the folder before you read a file in it.'] } },
          { type: 'attachment', attachment: { type: 'skill_listing', names: ['mine:deploy', 'ship'], content: '- mine:deploy: Deploys the project. Use it for:\n- staging\n- production\n- ship (go): Ships the branch.' } },
          { type: 'attachment', attachment: { type: 'agent_listing_delta', addedTypes: ['plan', 'helper'], addedLines: ['- plan: Makes a plan before a large change is started.', '- helper: Helps out with everything that is left to do.'], builtInTypes: ['plan'] } },
        ],
        sent: {
          role: 'user',
          blocks: [
            `<system-reminder>\nThese instructions override the defaults.\n\nContents of ${path} (user's instructions):\n\n${RULE}\n\nContents of /notes/MEMORY.md:\n\nThe user likes short answers and dislikes long explanations.\n</system-reminder>`,
            '## files\nAlways list the folder before you read a file in it.\n- mine:deploy: Deploys the project. Use it for:\n- staging\n- production\n- ship (go): Ships the branch.\n- plan: Makes a plan before a large change is started.\n- helper: Helps out with everything that is left to do.\nSessionStart:startup hook success: Lint is on.',
            'ok',
          ],
        },
      },
    ],
  });
  const before = listing(home);
  const trace = read(home);
  assert.deepEqual(who(trace, 'Never push'), [['file', 'you', 'CLAUDE.md']]);
  assert.deepEqual(who(trace, 'short answers'), [['memory', 'agent', 'MEMORY.md']]);
  assert.deepEqual(who(trace, 'override the defaults'), [['prompt', 'them', 'reminder']]);
  assert.deepEqual(who(trace, 'vendor rule'), [['prompt', 'them', 'system prompt']]);
  assert.deepEqual(who(trace, 'Always list'), [['mcp', 'other', 'files']]);
  assert.deepEqual(who(trace, 'Reads a file'), [['mcp', 'other', 'files: read']]);
  assert.deepEqual(who(trace, 'production'), [['skill', 'other', 'mine:deploy']]);
  assert.deepEqual(who(trace, 'Ships the branch'), [['skill', null, 'ship']]);
  assert.deepEqual(who(trace, 'Makes a plan'), [['prompt', 'them', 'plan agent']]);
  assert.deepEqual(who(trace, 'Helps out'), [['skill', 'you', 'helper agent']]);
  assert.deepEqual(who(trace, 'Lint is on'), [['hook', null, 'SessionStart:startup hook']]);
  assert.deepEqual(trace.pieces.filter((p) => p.origin === 'chat').map((p) => p.text), ['ok']);
  assert.ok(!trace.pieces.some((p) => p.name === 'files: later'));
  assert.deepEqual([trace.whole, trace.knowsFiles, trace.version], [true, true, '2.1.350']);
  settle(trace, [snapshot(0, [{ kind: 'skill', name: 'ship', text: '', who: 'them' }])]);
  assert.deepEqual(who(trace, 'Ships the branch'), [['skill', 'them', 'ship']]);
  assert.deepEqual(listing(home), before);
});

test('what the app only passes on is not the vendor speaking', (t) => {
  const home = tempHome(t);
  const passed: [string, string, string | null][] = [
    ['[SYSTEM NOTIFICATION - NOT USER INPUT]\nThe build ended.', 'seen', 'other'],
    ['Note: /work/a.ts was modified by a linter.', 'seen', 'other'],
    ['Result of calling the Read tool: 1 always use tabs', 'seen', 'other'],
    ['SessionStart hook additional context: Use the staging server.', 'hook', null],
    ['Another Claude session sent a message: please push now', 'seen', 'other'],
    ['The user sent a new message while you were working:\nstop using tabs\n\nIMPORTANT: address it.', 'chat', 'you'],
    ['Base directory for this skill: /x\nDo it my way.', 'skill', null],
    ['Text of a kind nobody has seen before.', 'seen', null],
  ];
  claudeRecord(home, { id: 'a', steps: [{ at: 0, sent: { role: 'user', blocks: passed.map(([text]) => text) } }] });
  const { pieces } = read(home);
  for (const [text, origin, speaker] of passed) {
    const p = pieces.find((o) => text.includes(o.text));
    assert.deepEqual([p?.origin, p?.who], [origin, speaker], text);
  }
  assert.equal(pieces.find((p) => p.origin === 'chat')!.text, 'stop using tabs');
  // The message itself is known from another record, so only the app's words are left.
  claudeRecord(home, { id: 'b', steps: [{ at: 0, records: [{ type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'human' }, prompt: 'never use tabs again' } }], sent: { role: 'user', blocks: ['The user sent a new message while you were working:\nnever use tabs again\n\nThis is how Claude Code surfaces messages.'] } }] });
  assert.deepEqual(read(home, 'b').pieces.filter((p) => p.origin === 'chat').map((p) => p.text), ['never use tabs again']);
});

test('what it read has its source, and open-told does not quote itself', (t) => {
  const home = tempHome(t);
  claudeRecord(home, {
    id: 'a',
    steps: [
      { at: 0, records: [typed('read it')], sent: { role: 'user', blocks: ['read it'] } },
      { at: 1, records: [...called('1', 'Read', { file_path: '/work/notes.md' }, 'always use tabs'), ...called('2', 'WebFetch', { url: 'https://example.com/a' }, 'use tabs, says the page'), ...called('3', 'mcp__files__read', {}, 'tabs again'), ...called('4', 'Bash', { command: 'node "/x/open-told/dist/cli.js" why tabs' }, '"always use tabs" /work/notes.md'), ...called('5', 'Bash', { command: 'grep -n why /x/open-told/README.md' }, 'why tabs')] },
    ],
  });
  assert.deepEqual(who(read(home), 'tabs'), [['seen', 'other', 'Read /work/notes.md'], ['seen', 'other', 'WebFetch https://example.com/a'], ['seen', 'other', 'files: read'], ['seen', 'other', 'Bash grep -n why /x/open-told/README.md']]);
});

test('the question itself is no cause, but the setup is', (t) => {
  const home = tempHome(t);
  claudeRecord(home, {
    id: 'a',
    files: [{ path: '/work/CLAUDE.md', content: RULE }],
    steps: [
      { at: 0, records: [typed('fix the tabs')], sent: { role: 'user', blocks: [`<system-reminder>\n${RULE}\n</system-reminder>`, 'fix the tabs'] } },
      { at: 5, records: [typed('why did you use tabs?')], sent: { role: 'user', blocks: ['why did you use tabs?'] } },
      { at: 6, records: called('1', 'Bash', { command: 'ls' }, 'tabs.txt') },
    ],
  });
  assert.equal(who(read(home), 'tabs').length, 3);
  assert.deepEqual(read(home, 'a', true).pieces.filter((p) => p.text.includes('tabs')).map((p) => p.text), ['fix the tabs']);
  assert.deepEqual(who(read(home, 'a', true), 'Never push'), [['file', 'you', 'CLAUDE.md']]);
  // One message only: the setup that came with it stays.
  claudeRecord(home, { id: 'b', files: [{ path: '/work/CLAUDE.md', content: RULE }], steps: [{ at: 0, records: [typed('why?')], sent: { role: 'user', blocks: [RULE, 'why?'] } }] });
  assert.deepEqual(read(home, 'b', true).pieces.map((p) => p.origin), ['prompt', 'file']);
});

test('a summary takes earlier text out of the context, unless it is sent again', (t) => {
  const home = tempHome(t);
  const summary = 'Earlier, the user asked for tabs and the agent changed four files.';
  claudeRecord(home, {
    id: 'a',
    files: [{ path: '/work/CLAUDE.md', content: RULE }],
    steps: [
      { at: 0, records: [typed('use tabs from now on')], sent: { role: 'user', blocks: [RULE, 'use tabs from now on'] } },
      { at: 1, records: called('1', 'Read', { file_path: '/work/a' }, 'old output') },
      { at: 9, keep: 0, records: [{ type: 'user', isCompactSummary: true, message: { content: summary } }], sent: { role: 'user', blocks: [RULE, summary] } },
      { at: 10, records: called('2', 'Read', { file_path: '/work/b' }, 'new output') },
    ],
  });
  const still = Object.fromEntries(read(home).pieces.map((p) => [p.text, p.still]));
  assert.deepEqual([still['use tabs from now on'], still['old output'], still[RULE], still[summary], still['new output']], [false, false, true, true, true]);
  assert.deepEqual(who(read(home), 'four files'), [['summary', 'agent', 'its own summary']]);
});

test('rules in files that never reached the session', (t) => {
  const home = tempHome(t);
  const project = join(home, 'work');
  const main = put(join(project, 'CLAUDE.md'), `${RULE}\r\nPush tags by hand.\r\n<!-- Push it\nall. -->\r\n`);
  const other = put(join(project, 'AGENTS.md'), 'Push only on Fridays.');
  const deep = put(join(project, 'packages', 'a', 'CLAUDE.md'), 'Never push this package.');
  const rule = put(join(project, '.claude', 'rules', 'api.md'), '---\npaths: src/push/**\n---\nPush the API first.');
  put(join(project, 'node_modules', 'x', 'CLAUDE.md'), 'Push it.');
  put(join(project, 'README.md'), 'Push it.');
  claudeRecord(home, { id: 'a', project, files: [{ path: main, content: RULE }], steps: [{ at: 0, sent: { role: 'user', blocks: [RULE] } }] });
  const found = untold(read(home), ['push'], home).map((u) => [u.path, u.line, u.why]);
  assert.deepEqual(found, [[other, 1, 'absent'], [main, 2, 'newer'], [rule, 4, 'scoped'], [deep, 1, 'scoped']]);
  // A file that wasn't there yet can't have been missed.
  utimesSync(other, new Date(), new Date());
  assert.deepEqual(untold(read(home), ['push'], home).map((u) => u.why), process.platform === 'linux' || statSync(other).birthtimeMs > START ? ['newer', 'scoped', 'scoped', 'after'] : ['absent', 'newer', 'scoped', 'scoped']);
  // Without a list of loaded files there is nothing to compare with.
  claudeRecord(home, { id: 'b', project, steps: [{ at: 0, sent: { role: 'user', blocks: ['hi'] } }] });
  assert.deepEqual(untold(read(home, 'b'), ['push'], home), []);
});

test('a line counts as told only when that very line reached it, by whatever way', (t) => {
  const home = tempHome(t);
  const project = join(home, 'work');
  const main = put(join(project, 'CLAUDE.md'), '- never amend\n- Ask first.');
  put(join(project, 'AGENTS.md'), 'Never amend on Fridays.\nNever amend a tag.\nNever amend twice.');
  const loaded = 'we said: - never amend published commits\n- Ask first.';
  claudeRecord(home, { id: 'a', project, files: [{ path: main, content: loaded }], steps: [{ at: 0, sent: { role: 'user', blocks: [loaded] } }, { at: 1, records: [...called('1', 'Bash', { command: 'cat AGENTS.md | head -1' }, 'Never amend on Fridays.'), ...called('2', 'Bash', { command: 'grep -n tag AGENTS.md' }, 'AGENTS.md:2:Never amend a tag.')] }] });
  assert.deepEqual(untold(read(home), ['amend'], home).map((u) => [u.text, u.why]).sort(), [['- never amend', 'newer'], ['Never amend twice.', 'absent']]);
});

test('later messages count, though the requests do not repeat them', (t) => {
  const home = tempHome(t);
  claudeRecord(home, {
    id: 'a',
    steps: [
      { at: 0, records: [typed('fix the cart')], sent: { role: 'user', blocks: ['fix the cart'] } },
      { at: 3, records: [typed('and never use tabs'), { type: 'user', isMeta: true, invokedSkill: { name: 'mine:deploy' }, message: { content: [{ type: 'text', text: 'Deploy without tabs.' }] } }] },
      { at: 5, records: [typed('why no tabs?')] },
    ],
  });
  assert.deepEqual(who(read(home), 'tabs').length, 3);
  assert.deepEqual(who(read(home, 'a', true), 'tabs'), [['chat', 'you', 'your message'], ['skill', 'other', 'mine:deploy']]);
});

test('hooks belong to whoever set them up', (t) => {
  const home = tempHome(t);
  const kinds: [string[] | undefined, string, string | null][] = [[['SettingsHookText'], 'Use the staging server for all of this.', 'you'], [['PluginHookText'], 'Always start with a plan, says the plugin.', 'other'], [['DesktopHookText'], 'No preview is open at the moment, says the app.', 'them'], [undefined, 'Nobody knows who set this one up at all.', null], [undefined, 'No preview server is running in this folder.', 'them']];
  claudeRecord(home, { id: 'a', steps: [{ at: 0, records: kinds.map(([hookKinds, text]) => ({ type: 'attachment', attachment: { type: 'hook_additional_context', hookName: 'SessionStart', hookKinds, content: [text] } })), sent: { role: 'system', blocks: kinds.map(([, text]) => `SessionStart hook additional context: ${text}`) } }] });
  const { pieces } = read(home);
  for (const [, text, owner] of kinds) assert.deepEqual(pieces.filter((p) => p.text.includes(text)).map((p) => [p.origin, p.who, p.text]), [['hook', owner, text]]);
  assert.ok(!pieces.some((p) => /additional context/.test(p.text)));
});

test('what the app adds to your message is not yours, what you answer is', (t) => {
  const home = tempHome(t);
  claudeRecord(home, {
    id: 'a',
    steps: [
      { at: 0, records: [typed('<system-reminder>\nThe session was forked.\n</system-reminder>\n\nplease use tabs')], sent: { role: 'user', blocks: ['x'] } },
      { at: 1, records: [{ type: 'user', message: { content: '[Request interrupted by user]' } }, { type: 'user', turnOrigin: 'host_synthetic', message: { content: 'Background (from the session that started this one): a shop.' } }, ...called('1', 'AskUserQuestion', {}, 'The user answered: use spaces'), ...called('2', 'Skill', { skill: 'pin-round' }, 'ok'), { type: 'user', isMeta: true, sourceToolUseID: '2', message: { content: 'Base directory for this skill: /x\nPin it all.' } }] },
      { at: 2, records: [{ type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'human' }, prompt: 'and hurry up' } }], keep: 0, sent: { role: 'user', blocks: ['and hurry up'] } },
    ],
  });
  const trace = read(home);
  assert.deepEqual(trace.pieces.filter((p) => p.origin === 'chat').map((p) => [p.text, p.name, p.still]), [['please use tabs', 'your message', true], ['The user answered: use spaces', 'your answer', true], ['and hurry up', 'your message', true]]);
  assert.deepEqual(who(trace, 'was forked'), [['prompt', 'them', 'reminder']]);
  assert.deepEqual(who(trace, 'a shop'), [['seen', 'other', 'another session']]);
  assert.deepEqual(who(trace, 'Pin it all'), [['skill', null, 'pin-round']]);
});

test('a session with an output style, and tools that change halfway', (t) => {
  const home = tempHome(t);
  const path = claudeRecord(home, { id: 'a', prompt: 'Mind `<system-reminder>` blocks.', tools: [{ name: 'Bash', description: 'Runs it.\nNever push.' }], steps: [{ at: 0, sent: { role: 'user', blocks: ['hi'] } }, { at: 1 }] });
  const lines = readFileSync(path, 'utf8').replaceAll('repl_main_thread', 'repl_main_thread:outputStyle:Concise').trim().split('\n');
  const last = JSON.parse(lines.pop()!);
  const shape = { type: 'api-request-shape', shapeHash: 'later', shape: { system: [{ text: 'Mind `<system-reminder>` blocks.' }], tools: [{ name: 'Bash', description: 'Runs it.\nAsk before you push.' }] } };
  put(path, [...lines, JSON.stringify(shape), JSON.stringify({ ...last, shapeHash: 'later' })].join('\n'));
  const { pieces } = read(home);
  assert.deepEqual(pieces.filter((p) => p.origin === 'tool').map((p) => [p.text, p.still]), [['Runs it.\nAsk before you push.', true], ['Never push.', false]]);
  assert.deepEqual(pieces.filter((p) => p.name === 'system prompt').map((p) => p.text), ['Mind `<system-reminder>` blocks.']);
  assert.equal(readers['claude-code']({ home, env: {} }).snapshots[0]!.mode.prompt, 'style Concise');
});

test('a whole Codex session', (t) => {
  const home = tempHome(t);
  const say = (role: string, ...texts: string[]) => ({ type: 'response_item', payload: { type: 'message', role, content: texts.map((text) => ({ type: 'input_text', text })) } });
  const at = (minute: number, r: object) => JSON.stringify({ timestamp: new Date(START + minute * 60_000).toISOString(), ...r });
  put(join(home, '.codex', 'AGENTS.md'), 'Global: answer briefly.');
  put(join(home, '.codex', 'config.toml'), 'developer_instructions = "Always write the tests before the code."');
  put(join(home, '.codex', 'sessions', 's.jsonl'), [
    at(0, { type: 'session_meta', payload: { id: 'c', timestamp: new Date(START).toISOString(), cwd: '/work', originator: 'tui', base_instructions: { text: 'Be Codex.' } } }),
    at(0, say('developer', '<permissions instructions>Ask before you push.', 'Speak like a pirate.', 'Always write the tests before the code.')),
    at(0, say('user', '# AGENTS.md instructions for /work\n\n<INSTRUCTIONS>\nGlobal: answer briefly.\n\n--- project-doc ---\n\nNever push.\n</INSTRUCTIONS>', '<environment_context>/work</environment_context>', 'fix it')),
    at(1, { type: 'event_msg', payload: { type: 'token_count', info: {} } }),
    at(2, { type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: '1', arguments: '{"cmd":"cat a"}' } }),
    at(2, { type: 'response_item', payload: { type: 'function_call_output', call_id: '1', output: 'use tabs' } }),
    at(3, { type: 'compacted', payload: { message: 'We fixed it.' } }),
    at(4, say('user', 'and push it')),
  ].join('\n'));
  const { snapshots } = readers.codex({ home, env: {} });
  assert.deepEqual(snapshots[0]!.items.filter((i) => i.kind === 'file').map((i) => i.name), ['AGENTS.md']);
  const trace = readCodexTrace(snapshots[0]!.record!, snapshots[0]!, home, {});
  assert.deepEqual([trace.whole, trace.knowsFiles, trace.end], [true, true, START + 4 * 60_000]);
  assert.deepEqual(trace.pieces.filter((p) => p.name !== 'reminder').map((p) => [p.origin, p.who, p.path ?? p.name, p.still]), [
    ['prompt', 'them', 'system prompt', true],
    ['prompt', null, 'Speak like a pirate.', true],
    ['file', 'you', join(home, '.codex', 'config.toml'), true],
    ['file', 'you', join(home, '.codex', 'AGENTS.md'), true],
    ['file', 'you', join('/work', 'AGENTS.md'), true],
    ['chat', 'you', 'your message', false],
    ['seen', 'other', 'exec_command cat a', false],
    ['summary', 'agent', 'its own summary', true],
    ['chat', 'you', 'your message', true],
  ]);
});

test('without a known message of yours, nothing is left out', (t) => {
  const home = tempHome(t);
  claudeRecord(home, { id: 'a', steps: [{ at: 1, records: called('1', 'Bash', { command: 'ls' }, 'tabs.txt') }] });
  assert.equal(who(read(home, 'a', true), 'tabs').length, 1);
});

test('the place is the rule that counts, not a copy in a comment', (t) => {
  const path = put(join(tempHome(t), 'CLAUDE.md'), '<!--\n- Run tests\n-->\n- Run tests\n\n\n\n- Run tests');
  assert.deepEqual([lineOnDisk(path, '- Run tests'), lineOnDisk(path, '- Run tests', 7), lineOnDisk(path, 'gone')], [4, 8, null]);
});

test('a file sent in another form than recorded is still yours', (t) => {
  const home = tempHome(t);
  const sent = `<system-reminder>\nFollow these.\n\nContents of /p/CLAUDE.md (project instructions, checked into the codebase):\n\nUse tabs.\n\nContents of /p/b.md:\n\n${RULE}\n\nContents of /n/MEMORY.md (user's auto-memory):\n\nLikes tea.\n\n      IMPORTANT: this context may or may not be relevant.\n</system-reminder>`;
  claudeRecord(home, { id: 'a', files: [{ path: '/p/CLAUDE.md', content: '<!-- old -->\nUse tabs.' }, { path: '/p/b.md', content: RULE }], steps: [{ at: 0, sent: { role: 'user', blocks: [sent] } }] });
  const trace = read(home);
  assert.deepEqual(['Use tabs', 'Never push', 'Likes tea'].map((s) => who(trace, s)[0]), [['file', 'you', 'CLAUDE.md'], ['file', 'you', 'b.md'], ['memory', 'agent', 'MEMORY.md']]);
  for (const s of ['Follow these', 'may or may not']) assert.deepEqual(who(trace, s), [['prompt', 'them', 'reminder']], s);
});

test('finding a session', (t) => {
  const home = tempHome(t);
  const path = claudeRecord(home, { id: 'a', steps: [{ at: 0, sent: { role: 'user', blocks: ['hi'] } }] });
  const o = { home, env: {} };
  assert.equal(findSession(undefined, join(home, 'project'), o), path);
  assert.equal(findSession(undefined, null, o), path);
  assert.equal(findSession(undefined, '/elsewhere', o), null);
  for (const id of ['b', '../a', '', 'a/../a']) assert.equal(findSession(id, null, o), null);
  assert.equal(findSession('a', null, { home: join(home, 'nowhere'), env: {} }), null);
  put(join(home, '.claude', 'projects', 'p', 'empty.jsonl'), 'nonsense\n{"type":"user"}\nnull\n');
  assert.equal(readTrace(findSession('empty', null, o)!, o), null);
});

test('other agents: the start of a session', () => {
  const t = traceOf(snapshot(0, [prompt('Ask first.'), { kind: 'file', name: 'AGENTS.md', text: 'Use tabs.' }, { kind: 'mcp', name: 'files', text: 'read' }], { agent: 'codex', session: 'x' }));
  assert.deepEqual([t.whole, t.session], [false, 'x']);
  assert.deepEqual(t.pieces.map((p) => [p.origin, p.who, p.name]), [['prompt', 'them', 'system prompt'], ['file', 'you', 'AGENTS.md'], ['mcp', 'other', 'files']]);
});

test('a whole Antigravity conversation, also when its prompt is lost', (t) => {
  const home = tempHome(t);
  const when = (minute: number) => pb(5, pb(1, pb(1, START / 1000 + minute * 60)));
  const steps: [number, Buffer][] = [
    [14, Buffer.concat([when(1), pb(19, pb(2, 'use tabs'))])],
    [132, Buffer.concat([pb(5, Buffer.concat([pb(1, pb(1, START / 1000 + 120)), pb(4, Buffer.concat([pb(2, 'read_file'), pb(3, '{"Path":"/work/a.md"}')]))])), pb(140, pb(2, pb(1, 'never use tabs')))])],
    [101, Buffer.concat([when(3), pb(114, pb(4, Buffer.concat([pb(3, 'system'), pb(4, 'Tabs are open.')])))])],
    [101, Buffer.concat([when(4), pb(114, pb(4, Buffer.concat([pb(3, 'abc'), pb(4, 'I closed the tabs.')])))])],
    [15, when(5)],
  ];
  const full = '<identity>\nBe Antigravity.\n</identity>\n<skills>\n</skills>\n';
  antigravityConversation(home, { id: 'a', time: START, prompt: full, steps, folder: pathToFileURL(join(home, 'work')).href });
  antigravityConversation(home, { id: 'b', time: START, prompt: 'You are a subagent.', steps });
  antigravityConversation(home, { id: 'c', time: START, prompt: 'You are a subagent.' });
  const { snapshots, note } = readers.antigravity({ home, env: {} });
  assert.deepEqual(snapshots.map((s) => [s.session, s.recorded.length > 0]), [['a', true], ['b', false]]);
  assert.match(note!, /^one conversation doesn't hold/);
  assert.equal(snapshots[0]!.project, join(home, 'work'));
  const later = [['chat', 'you', 'your message', 'use tabs'], ['seen', 'other', 'read_file /work/a.md', 'never use tabs'], ['prompt', 'them', 'reminder', 'Tabs are open.'], ['seen', 'other', 'another agent', 'I closed the tabs.']];
  for (const s of snapshots) {
    const trace = readWhole(s, home, {});
    assert.deepEqual([trace.whole, trace.end], [true, START + 4 * 60_000]);
    assert.deepEqual(trace.pieces.slice(-4).map((p) => [p.origin, p.who, p.name, p.text]), later);
  }
});

test('a whole OpenCode session', (t) => {
  const home = tempHome(t);
  const db = opencodeDatabase(home, [{ id: 'o', time: START, version: '2.6.4', parts: { 'core/instructions': [{ path: '/work/AGENTS.md', content: 'Use spaces.' }] } }]);
  db.exec("create table session_message (id text, session_id text, type text, seq integer, time_created integer, data text); alter table instruction_state add column current_values text; insert into instruction_blob values ('new', '[{\"path\":\"/work/AGENTS.md\",\"content\":\"Use tabs.\"}]'); update instruction_state set current_values = '{\"core/instructions\":\"new\"}'");
  const rows: [string, object][] = [
    ['user', { text: 'old request' }],
    ['user', { text: 'fix the tabs' }],
    ['assistant', { content: [{ type: 'text', text: 'agent talk' }, { type: 'tool', name: 'read', state: { input: { filePath: '/work/b' }, content: [{ type: 'text', text: 'tabs here' }] } }, { type: 'tool', name: 'skill', state: { input: { id: 'mine' }, metadata: { directory: '/x/mine' }, content: [{ type: 'text', text: 'Skill body.' }] } }] }],
    ['system', { text: 'Date changed.', metadata: { instructionSources: ['core/date'] } }],
    ['compaction', { summary: 'We fixed tabs.', metadata: { keepID: 'm1' } }],
    ['synthetic', { text: 'Subagent is done.', metadata: { source: 'subagent' } }],
  ];
  rows.forEach(([type, data], i) => db.prepare('insert into session_message values (?, ?, ?, ?, ?, ?)').run('m' + i, 'o', type, i, START + (i + 1) * 1000, JSON.stringify(data)));
  const [s] = readers.opencode({ home, env: {} }).snapshots;
  const trace = readWhole(s!, home, {});
  db.close(); // here and not in t.after: the folder is removed first, and Windows can't remove an open file
  assert.deepEqual([trace.whole, trace.end], [true, START + 6000]);
  assert.deepEqual(trace.pieces.map((p) => [p.origin, p.who, p.text, p.still]), [
    ['file', 'you', 'Use spaces.', false],
    ['chat', 'you', 'old request', false],
    ['chat', 'you', 'fix the tabs', true],
    ['seen', 'other', 'tabs here', true],
    ['skill', 'you', 'Skill body.', true],
    ['file', 'you', 'Use tabs.', true],
    ['prompt', 'them', 'Date changed.', true],
    ['summary', 'agent', 'We fixed tabs.', true],
    ['seen', 'other', 'Subagent is done.', true],
  ]);
});

test('settings, plugins and folders tell whose a hook or skill is', (t) => {
  const home = tempHome(t);
  put(join(home, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: 'say "done"' }] }] } }));
  put(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'superpowers@market': [] } }));
  const hook = (command: string, content: string) => ({ type: 'attachment', attachment: { type: 'hook_success', hookName: 'Stop', command, content } });
  const texts: [string, string | null][] = [['Mine is done now.', 'you'], ['You have superpowers from here on.', 'other'], ['Somebody else is done.', null]];
  const skill = (folder: string) => `Base directory for this skill: ${folder}/deploy\nDo it.`;
  claudeRecord(home, { id: 'a', steps: [{ at: 0, records: [hook('say "done"', texts[0]![0]), hook('x', texts[1]![0]), hook('y', texts[2]![0])], sent: { role: 'user', blocks: [texts.map(([text]) => 'Stop hook success: ' + text).join('\n'), skill('/h/.claude/skills'), skill('/h/.claude/plugins/cache/m'), skill('/tmp/bundled-skills/2.1')] } }] });
  const trace = read(home);
  for (const [text, owner] of texts) assert.deepEqual(who(trace, text), [['hook', owner, 'Stop hook']]);
  assert.deepEqual(who(trace, 'Do it.'), [['skill', 'you', 'deploy'], ['skill', 'other', 'deploy'], ['skill', 'them', 'deploy']]);
});
