import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, steps } from '../src/changes.ts';
import { gist, wordDiff } from '../src/diff.ts';
import { LineSplitter } from '../src/files.ts';
import { at, number, text } from '../src/protobuf.ts';
import { opensImmutable } from '../src/sqlite.ts';
import { normalizer, printable, toolText } from '../src/text.ts';
import { HOUR, pb } from './fixtures.ts';

const history = (s: string) => [...s].map((c) => c === '#');
const found = (s: string, times?: number[]) => steps(history(s), 2, times).map((x) => (x.appeared ? '+' : '-') + x.index);

test('a line that appears or disappears for good is a step', () => {
  assert.deepEqual(found('....####'), ['+4']);
  assert.deepEqual(found('####....'), ['-4']);
  assert.deepEqual(found('...####...'), ['+3', '-7']);
  assert.deepEqual(found('########'), []);
});

test('a line that comes and goes is a setting, not a change', () => {
  assert.deepEqual(found('..##..##..##'), []);
  assert.deepEqual(found('.#.#.#.#'), []);
});

test('one odd session does not hide a change, and is none itself', () => {
  assert.deepEqual(found('........####.#######'), ['+8']);
  assert.deepEqual(found('########.########'), []);
  assert.deepEqual(found('.......#'), []);
});

test('there and gone within a day is a trial', () => {
  const hourly = (n: number, step: number) => Array.from({ length: n }, (_, i) => i * step * HOUR);
  assert.deepEqual(found('...####...', hourly(10, 1)), []);
  assert.deepEqual(found('...####...', hourly(10, 24)), ['+3', '-7']);
});

test('versions are ordered as numbers, previews before their release', () => {
  const sorted = ['2.1.10', '0.155.0', '2.1.9', '0.155.0-alpha.16', '0.155.0-alpha.9'].sort(compareVersions);
  assert.deepEqual(sorted, ['0.155.0-alpha.9', '0.155.0-alpha.16', '0.155.0', '2.1.9', '2.1.10']);
});

test('what differs in every session is not a difference', () => {
  const a = normalizer('/home/me', '/home/me/one')('In /home/me/one/src on 2026-11-01, id 00000000-1111-4222-8333-444455556666, 15000000 left');
  const b = normalizer('/home/me', '/home/me/two')('In /home/me/two/src on 2026-12-02, id 99999999-1111-4222-8333-444455556666, 14000000 left');
  assert.equal(a, b);
  assert.notEqual(normalizer('/h', '/p')('at most 3 agents'), normalizer('/h', '/p')('at most 5 agents'));
});

test('nothing in a prompt can drive the terminal', () => {
  assert.equal(printable('a\u001b[31mred\u001b[0m\u001b]0;title\u0007 \u202eb\u009b2J'), 'ared]0;title b2J');
  assert.equal(printable('tab\tand ünïcödé 日本 stay'), 'tab\tand ünïcödé 日本 stay');
});

test('one new option in a schema is one new line', () => {
  const lines = (values: string[]) => toolText('Runs.', { properties: { mode: { enum: values } } }).split('\n');
  assert.deepEqual(lines(['a', 'b']).filter((l) => !lines(['a']).includes(l)), ['mode.enum[]: b']);
});

const line = (text: string) => ({ item: 'x', text });
const words = (a: string, b: string) => wordDiff(a, b).map((p) => p.kind + p.words.join(' '));

test('a new wording is compared word by word', () => {
  assert.deepEqual(words('Ask before you delete files.', 'Ask before you delete files.'), ['=Ask before you delete files.']);
  assert.deepEqual(words('Ask before you delete any files.', 'Ask before you delete or move any files.'), ['=Ask before you delete', '+or move', '=any files.']);
  assert.deepEqual(words('', 'New.'), ['+New.']);
  // the lone "and" between two changes is not worth keeping apart
  assert.deepEqual(words('Use red and blue in all your charts.', 'Use teal and pink in all your charts.'), ['=Use', '-red and blue', '+teal and pink', '=in all your charts.']);
  const [a, b] = ['a b c d e f g', 'b c x e g h'];
  const side = (kind: string) => wordDiff(a, b).filter((p) => p.kind !== kind).flatMap((p) => p.words).join(' ');
  assert.deepEqual([side('+'), side('-')], [a, b]);
});

test('a title says what is new, not how the line begins', () => {
  assert.equal(gist([line('- **Never** push to main.')], []), 'added: Never push to main.');
  assert.equal(gist([], [line('/** Runs a command. */')]), 'removed: Runs a command.');
  assert.equal(gist([line('Before you delete any files or folders, ask the user first.')], [line('Before you delete any files or folders, ask.')]), 'reworded: Before you delete any files… now "ask the user first."');
  assert.equal(gist([line('Before you delete any files or folders, ask.')], [line('Before you delete any files or folders, ask. Then wait for a clear yes.')]), 'reworded: Before you delete any files… now without "Then wait for a clear yes."');
  assert.equal(gist([line('mode.description: How to run it.')], []), 'added: mode: How to run it.');
  assert.equal(gist(['a', 'b', 'c', 'd'].map((v) => line('Model.enum[]: ' + v)), []), '4 new options for Model: a, b, c…');
});

test('lines survive being cut anywhere', () => {
  const data = Buffer.from('one\ntwö\n\nfour');
  for (let size = 1; size <= data.length; size++) {
    const got: string[] = [];
    const lines = new LineSplitter((l) => got.push(l.toString()) > 0);
    for (let i = 0; i < data.length; i += size) lines.push(data.subarray(i, i + size));
    lines.end();
    assert.deepEqual(got, ['one', 'twö', '', 'four']);
  }
});

test('protobuf fields are found by number, and damaged data by nobody', () => {
  const message = pb(1, Buffer.concat([pb(1, 'hello'), pb(3, 1_766_000_000), pb(8, 'x'), pb(8, 'y')]));
  assert.equal(text(at(message, 1, 1)[0]), 'hello');
  assert.equal(number(at(message, 1, 3)[0]), 1_766_000_000);
  assert.deepEqual(at(message, 1, 8).map(text), ['x', 'y']);
  assert.deepEqual(at(message.subarray(0, 6), 1, 1), []);
});

test('which Node opens a database as immutable', () => {
  assert.deepEqual(['22.12.0', '22.15.0', '23.9.0', '23.10.0', '24.0.0'].map(opensImmutable), [false, true, false, true, true]);
});
