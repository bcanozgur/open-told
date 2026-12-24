import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dater } from '../src/evidence.ts';
import { short } from '../src/why.ts';
import { excerpt, matcher, paragraph, search } from '../src/search.ts';
import { traceOf, type Origin, type Piece } from '../src/trace.ts';
import { HOUR, prompt, snapshot, START } from './fixtures.ts';

const piece = (origin: Origin, text: string, more: Partial<Piece> = {}): Piece => ({ origin, who: 'you', name: origin, text, time: 0, still: true, ...more });

test('a word is found at the start of a word, in any language', () => {
  const finds = (word: string, text: string) => matcher(word).test(text);
  assert.ok(finds('commit', 'After you Committed it'));
  assert.ok(!finds('commit', 'recommit'));
  assert.ok(finds('co-authored-by', 'add `Co-Authored-By: x`'));
  assert.ok(finds('new  file', 'a new file'));
  assert.ok(finds('sakın', 'Sakın push etme') && !finds('kın', 'sakın'));
  assert.ok(finds('c++', 'use c++ here') && !finds('a.c', 'abc'));
});

test('a sentence broken over lines is quoted whole', () => {
  const lines = ['# Style', 'Break lines in docs', 'after 80 characters, and never add', 'emoji to them.', 'Next rule.', '', '- one', '- two', '  goes on'];
  const whole = 'Break lines in docs after 80 characters, and never add emoji to them.';
  assert.deepEqual([1, 2, 3].map((i) => paragraph(lines, i).text), [whole, whole, whole]);
  assert.equal(whole.slice(paragraph(lines, 2).offset, paragraph(lines, 2).offset + 5), 'after');
  assert.deepEqual([0, 4, 6, 8].map((i) => paragraph(lines, i).text), ['# Style', 'Next rule.', '- one', '- two goes on']);
});

test('a long line is cut around the match', () => {
  const line = 'Filler words. '.repeat(60) + 'Never push to main. ' + 'More filler. '.repeat(60);
  const text = excerpt(line, line.indexOf('push'));
  assert.ok(text.startsWith('…Never push to main.') && text.endsWith('…') && text.length < 330);
  assert.equal(excerpt('short', 0), 'short');
});

test('orders before mentions, your words before what it read, and each line once', () => {
  const groups = search([
    piece('seen', 'git push output', { who: 'other', name: 'Bash a' }),
    piece('seen', 'git push output', { who: 'other', name: 'Bash b' }),
    piece('file', '# Push\nThe push script is old.\nNever push to main.'),
    piece('skill', 'Push it.', { who: 'them' }),
    piece('skill', 'Push that.'),
  ], ['push', ' ', 'push']);
  assert.deepEqual(groups.map((g) => [g.origin, g.who, g.total]), [['file', 'you', 2], ['skill', 'them', 1], ['skill', 'you', 1], ['seen', 'other', 1]]);
  assert.deepEqual(groups[0]!.hits.map((h) => [h.text, h.line]), [['Never push to main.', 3], ['The push script is old.', 2]]);
  assert.deepEqual(search([piece('file', '# Push')], ['push'])[0]!.hits[0]!.text, '# Push');
  assert.equal(search([piece('file', 'a push.\nb push.\nc push.')], ['push'], 2)[0]!.hits.length, 2);
  assert.deepEqual(search([piece('file', 'x')], [' ']), []);
});

test('since when a line is there', () => {
  const sessions = [0, 1, 2, 3].map((h) => snapshot(h, [prompt(...(h < 2 ? [] : ['Never push.']))], { version: '1.' + h }));
  const trace = traceOf(sessions[3]!);
  const since = dater(trace, [...sessions].reverse(), '/home/me');
  const p = trace.pieces[0]!;
  assert.deepEqual(since(p, 'Never push.'), { time: START + 2 * HOUR, version: '1.2', without: 2 });
  assert.equal(since(p, 'Always be careful.')!.without, 0);
  assert.equal(since(p, 'It works in /home/me/project.'), null);
  assert.equal(since({ ...p, origin: 'seen' }, 'Never push.'), null);
});

test('only your own home folder is shortened', () => {
  assert.deepEqual(['/Users/bob', '/Users/bob/x', '/Users/bobby/x', '/x'].map((p) => short(p, '/Users/bob')), ['~', '~/x', '/Users/bobby/x', '/x']);
});
