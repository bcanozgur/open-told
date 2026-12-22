#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findChanges, isSmall } from './changes.ts';
import { agents, readers } from './readers/index.ts';
import { AGENTS, day, dim, headline, legend, list, show, summary, type Style } from './render.ts';
import { sqlite } from './sqlite.ts';
import { printable } from './text.ts';
import type { Agent, ReadResult } from './types.ts';

const HELP = `open-told: a git log for what your coding agents are told

Usage
  open-told              the latest changes in the prompts, tools and files your agents are given
  open-told show <id>    the text of one change

Options
  --agent <name>         only claude-code, codex, antigravity or opencode
  --by <you|them>        only your changes, or only the vendor's
  --since <when>         a date (2026-12-01) or a number of days (30d)
  --all                  every change, small ones included
  --json                 machine-readable output
  -h, --help
  -v, --version

It reads the session records the agents already keep on this computer.
It changes nothing and sends nothing.`;

const LATEST = 20;

class UsageError extends Error {}

function since(value: string): number {
  const days = /^(\d+)d$/.exec(value);
  if (days) return Date.now() - Number(days[1]) * 86_400_000;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + 'T00:00:00').getTime() : NaN;
  if (Number.isNaN(date)) throw new UsageError(`--since takes a date like 2026-12-01 or a number of days like 30d, not "${value}"`);
  return date;
}

function read(wanted: readonly Agent[]): ReadResult[] {
  const live = process.stderr.isTTY;
  const results = wanted.map((agent): ReadResult => {
    let last = 0;
    const onProgress = (done: number, total: number) => {
      if (!live || Date.now() - last < 80) return;
      last = Date.now();
      process.stderr.write(`\r\u001b[KReading ${AGENTS[agent]} ${done}/${total}`);
    };
    try {
      return readers[agent]({ home: homedir(), env: process.env, onProgress });
    } catch (e) {
      // The formats aren't documented. When one changes, the other agents still work.
      return { agent, snapshots: [], unreadable: 0, note: `could not be read (${e instanceof Error ? e.message : e})` };
    }
  });
  if (live) process.stderr.write('\r\u001b[K');
  return results;
}

function main(argv: string[]): void {
  const { values, positionals } = parse(argv);
  if (values.help) return console.log(HELP);
  if (values.version) return console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);

  const [command, id, ...rest] = positionals;
  if ((command && command !== 'show') || rest.length) throw new UsageError(`unknown command "${positionals.join(' ')}"`);
  if (command === 'show' && !/^[0-9a-f]{4,}$/.test(id ?? '')) throw new UsageError('show needs the id of a change, as printed by open-told');
  if (values.agent && !agents.includes(values.agent as Agent)) throw new UsageError(`--agent takes one of ${agents.join(', ')}`);
  if (values.by && !['you', 'them'].includes(values.by)) throw new UsageError('--by takes you or them');
  const from = values.since ? since(values.since) : 0;

  const results = read(values.agent ? [values.agent as Agent] : agents);
  const changes = findChanges(results.flatMap((r) => r.snapshots), homedir());
  const tty = Boolean(process.stdout.isTTY);
  const style: Style = { color: tty && !process.env.NO_COLOR, wrap: tty, width: process.stdout.columns || 120 };

  if (command === 'show') {
    const found = changes.filter((c) => c.id.startsWith(id!));
    if (found.length !== 1) throw new UsageError(found.length ? `${id} matches ${found.length} changes, use more of the id` : `no change with id ${id}`);
    return console.log(values.json ? JSON.stringify(found[0], null, 2) : show(found[0]!, style));
  }

  const matching = changes.filter((c) => c.time >= from && (!values.by || c.who === values.by));
  if (values.json) return console.log(JSON.stringify(matching, null, 2));
  const shown = values.all ? matching : matching.filter((c) => !isSmall(c));
  const page = values.all || values.since ? shown : shown.slice(0, LATEST);
  const [period, counted] = values.since ? [`Since ${day(from)}`, shown] : values.all ? ['All time', shown] : ['Last 30 days', shown.filter((c) => c.time >= Date.now() - 30 * 86_400_000)];
  const top = headline(counted, period, style);
  const out = page.length ? [...(top ? [top, ''] : []), list(page, style), '', dim(legend(page), style)] : ['No changes found.', ''];
  const hidden = [
    shown.length > page.length && `${shown.length - page.length} older`,
    matching.length > shown.length && `${matching.length - shown.length} small`,
  ].filter(Boolean);
  if (page.length) out.push(`Read one: open-told show ${(page.find((c) => c.who === 'them') ?? page[0]!).id}${hidden.length ? `   Not shown: ${hidden.join(', ')} (--all)` : ''}`);
  else if (hidden.length) out.push(`Not shown: ${hidden.join(', ')} (--all)`);
  out.push(dim(summary(results), style));
  console.log(out.join('\n'));
}

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        agent: { type: 'string' },
        by: { type: 'string' },
        since: { type: 'string' },
        all: { type: 'boolean' },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

// Closing the pipe early, as `open-told | head` does, is no error.
process.stdout.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EPIPE') process.exit(0);
  throw e;
});

// Node 22.5 to 22.12 have SQLite behind a flag, and a flag can only be set at the start.
if (!sqlite() && !process.execArgv.includes('--experimental-sqlite') && process.allowedNodeEnvironmentFlags.has('--experimental-sqlite')) {
  const args = [...process.execArgv, '--experimental-sqlite', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)];
  process.exitCode = spawnSync(process.execPath, args, { stdio: 'inherit' }).status ?? 1;
} else {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`open-told: ${printable(e.message)}\nTry: open-told --help`);
    process.exitCode = 2;
  }
}
