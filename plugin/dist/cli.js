#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findChanges, isSmall } from './changes.js';
import { agents, readers } from './readers/index.js';
import { readWhole } from './readers/whole.js';
import { AGENTS, day, dim, headline, legend, list, show, summary } from './render.js';
import { browse, serve } from './server.js';
import { sqlite } from './sqlite.js';
import { printable } from './text.js';
import { findSession, readTrace } from './trace.js';
import { answer, report } from './why.js';
const HELP = `open-told: find out who told your coding agent to do that

Usage
  open-told                  open the page: everything your agent was told, searchable
  open-told why <words...>   who told it that? Lines with any of these words, and whose they are
  open-told log              what changed lately in the prompts, tools and files it is given
  open-told show <id>        the text of one change

Options for the page and why
  --session <id>             a session; otherwise the newest one of Claude Code in this folder
  --before-last-message      for why: leave out the last message and what followed it
  --no-browser               for the page: only print its address

Options for log
  --agent <name>             only claude-code, codex, antigravity or opencode
  --by <you|them>            only your changes, or only the vendor's
  --since <when>             a date (2026-12-01) or a number of days (30d)
  --all                      every change, small ones included

  --json                     machine-readable output, for why, log and show
  -h, --help
  -v, --version

It reads the session records the agents already keep on this computer.
It changes nothing and sends nothing.`;
const LATEST = 20;
class UsageError extends Error {
}
function since(value) {
    const days = /^(\d+)d$/.exec(value);
    if (days)
        return Date.now() - Number(days[1]) * 86_400_000;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + 'T00:00:00').getTime() : NaN;
    if (Number.isNaN(date))
        throw new UsageError(`--since takes a date like 2026-12-01 or a number of days like 30d, not "${value}"`);
    return date;
}
function read(wanted) {
    const live = process.stderr.isTTY;
    const results = wanted.map((agent) => {
        let last = 0;
        const onProgress = (done, total) => {
            if (!live || Date.now() - last < 80)
                return;
            last = Date.now();
            process.stderr.write(`\r\u001b[KReading ${AGENTS[agent]} ${done}/${total}`);
        };
        try {
            return readers[agent]({ home: homedir(), env: process.env, onProgress });
        }
        catch (e) {
            // The formats aren't documented. When one changes, the other agents still work.
            return { agent, snapshots: [], unreadable: 0, note: `could not be read (${e instanceof Error ? e.message : e})` };
        }
    });
    if (live)
        process.stderr.write('\r\u001b[K');
    return results;
}
function main(argv) {
    const { values, positionals } = parse(argv);
    if (values.help)
        return console.log(HELP);
    if (values.version)
        return console.log(version());
    const [named, ...operands] = positionals;
    const command = named ?? (values.all || values.json || values.agent || values.by || values.since ? 'log' : 'open');
    if (!['open', 'why', 'log', 'show'].includes(command))
        throw new UsageError(`unknown command "${positionals.join(' ')}"`);
    if (command === 'open')
        return void open(operands, values);
    if (command === 'why')
        return why(operands, values);
    const [id, ...rest] = operands;
    if (rest.length || (command === 'log' && id))
        throw new UsageError(`${command} doesn't take "${operands.join(' ')}"`);
    if (command === 'show' && !/^[0-9a-f]{4,}$/.test(id ?? ''))
        throw new UsageError('show needs the id of a change, as printed by open-told');
    if (values.agent && !agents.includes(values.agent))
        throw new UsageError(`--agent takes one of ${agents.join(', ')}`);
    if (values.by && !['you', 'them'].includes(values.by))
        throw new UsageError('--by takes you or them');
    const from = values.since ? since(values.since) : 0;
    const results = read(values.agent ? [values.agent] : agents);
    const changes = findChanges(results.flatMap((r) => r.snapshots), homedir());
    const tty = Boolean(process.stdout.isTTY);
    const style = { color: tty && !process.env.NO_COLOR, wrap: tty, width: process.stdout.columns || 120 };
    if (command === 'show') {
        const found = changes.filter((c) => c.id.startsWith(id));
        if (found.length !== 1)
            throw new UsageError(found.length ? `${id} matches ${found.length} changes, use more of the id` : `no change with id ${id}`);
        return console.log(values.json ? JSON.stringify(found[0], null, 2) : show(found[0], style));
    }
    const matching = changes.filter((c) => c.time >= from && (!values.by || c.who === values.by));
    if (values.json)
        return console.log(JSON.stringify(matching, null, 2));
    const shown = values.all ? matching : matching.filter((c) => !isSmall(c));
    const page = values.all || values.since ? shown : shown.slice(0, LATEST);
    const [period, counted] = values.since ? [`Since ${day(from)}`, shown] : values.all ? ['All time', shown] : ['Last 30 days', shown.filter((c) => c.time >= Date.now() - 30 * 86_400_000)];
    const top = headline(counted, period, style);
    const out = page.length ? [...(top ? [top, ''] : []), list(page, style), '', dim(legend(page), style)] : ['No changes found.', ''];
    const hidden = [
        shown.length > page.length && `${shown.length - page.length} older`,
        matching.length > shown.length && `${matching.length - shown.length} small`,
    ].filter(Boolean);
    if (page.length)
        out.push(`Read one: open-told show ${(page.find((c) => c.who === 'them') ?? page[0]).id}${hidden.length ? `   Not shown: ${hidden.join(', ')} (--all)` : ''}`);
    else if (hidden.length)
        out.push(`Not shown: ${hidden.join(', ')} (--all)`);
    out.push(dim(summary(results), style));
    console.log(out.join('\n'));
}
/** From the plugin's manifest: an installed plugin has no package.json. */
function version() {
    for (const place of ['../.claude-plugin/plugin.json', '../plugin/.claude-plugin/plugin.json']) {
        try {
            return JSON.parse(readFileSync(new URL(place, import.meta.url), 'utf8')).version;
        }
        catch {
            // running from the source, one folder up
        }
    }
    return 'unknown';
}
function open(words, values) {
    const wanted = values.session ?? process.env.CLAUDE_CODE_SESSION_ID;
    if (wanted !== undefined && !/^[\w-]+$/.test(wanted))
        throw new UsageError('--session takes the id of a session');
    const here = wanted ?? (findSession(undefined, process.cwd()) ?? '').split(/[\\/]/).at(-1).replace(/\.jsonl$/, '');
    if (values.detach) {
        // For an agent's shell, which waits until the command ends: a second process keeps the page open.
        const args = [...process.execArgv, fileURLToPath(import.meta.url), 'open', ...(values['no-browser'] ? ['--no-browser'] : []), ...(here ? ['--session', here] : []), '--', ...words];
        const child = spawn(process.execPath, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        child.stderr.on('data', (d) => process.stderr.write(d));
        child.stdout.once('data', (d) => {
            process.stdout.write(d);
            child.stdout.destroy();
            child.stderr.destroy();
            child.unref();
        });
        child.once('exit', (status) => (process.exitCode = status ?? 1));
        return;
    }
    serve((all) => read(all ? agents : ['claude-code'])).then(({ server, url }) => {
        const address = url + (here ? `&session=${here}` : '') + (words.length ? `&q=${encodeURIComponent(words.join(' '))}` : '');
        if (values['no-browser'])
            return console.log(`Open this address. It works once: ${address}`);
        const done = browse(address);
        server.once('opened', done).once('close', done);
        console.log(`The page opens in your browser, and closes itself when you leave it. If none opened, go to this address. It works once:\n${address}`);
    }, (e) => {
        console.error(`open-told: could not open the page (${e.message})`);
        process.exitCode = 1;
    });
}
function session(values) {
    // Claude Code names its session to the commands it runs.
    const id = values.session ?? process.env.CLAUDE_CODE_SESSION_ID;
    const path = findSession(id, process.cwd());
    const trace = path && readTrace(path, { beforeLastMessage: values['before-last-message'] ?? false });
    if (trace)
        return trace;
    if (values.session && !path) {
        const other = read(agents.filter((a) => a !== 'claude-code')).flatMap((r) => r.snapshots).find((s) => s.session === values.session);
        if (other)
            return readWhole(other, homedir(), process.env);
    }
    throw new UsageError(path ? `session ${basename(path, '.jsonl')} is too old, or has no answer yet: Claude Code didn't record what it was told` : id ? `no session ${id}` : 'no Claude Code session was started in this folder. Name one with --session, or pick one on the page: open-told');
}
function why(words, values) {
    if (!words.length)
        throw new UsageError('why needs words to look for, such as: open-told why commit push');
    const trace = session(values);
    const found = answer(trace, words, read([trace.agent]).flatMap((r) => r.snapshots));
    const tty = Boolean(process.stdout.isTTY);
    if (values.json)
        return console.log(JSON.stringify({ session: trace.session, version: trace.version, whole: trace.whole, ...found }, null, 2));
    console.log(report(trace, found, { color: tty && !process.env.NO_COLOR, wrap: tty, width: process.stdout.columns || 120 }));
}
/** `why --no-verify` looks for a word that happens to start with a dash. */
function quoteWords(argv) {
    const at = argv.findIndex((a, i) => !a.startsWith('-') && argv[i - 1] !== '--session');
    if (argv[at] !== 'why')
        return argv;
    const words = [];
    const options = argv.slice(0, at);
    for (let i = at + 1; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--')
            return ['why', ...options, '--', ...words, ...argv.slice(i + 1)];
        if (arg === '--session')
            options.push(arg, ...argv.slice(++i, i + 1));
        else if (/^(?:--session=.*|--before-last-message|--json|--help|-h)$/.test(arg))
            options.push(arg);
        else
            words.push(arg);
    }
    return ['why', ...options, '--', ...words];
}
function parse(argv) {
    try {
        return parseArgs({
            args: quoteWords(argv),
            allowPositionals: true,
            options: {
                agent: { type: 'string' },
                by: { type: 'string' },
                since: { type: 'string' },
                all: { type: 'boolean' },
                json: { type: 'boolean' },
                session: { type: 'string' },
                'before-last-message': { type: 'boolean' },
                'no-browser': { type: 'boolean' },
                detach: { type: 'boolean' },
                help: { type: 'boolean', short: 'h' },
                version: { type: 'boolean', short: 'v' },
            },
        });
    }
    catch (e) {
        throw new UsageError(e.message);
    }
}
// The page outlives the command that opened it with --detach, and then nobody reads this.
process.stderr.on('error', () => { });
// Closing the pipe early, as `open-told | head` does, is no error.
process.stdout.on('error', (e) => {
    if (e.code === 'EPIPE')
        process.exit(0);
    throw e;
});
// Node 22.5 to 22.12 have SQLite behind a flag, and a flag can only be set at the start.
if (!sqlite() && !process.execArgv.includes('--experimental-sqlite') && process.allowedNodeEnvironmentFlags.has('--experimental-sqlite')) {
    const args = [...process.execArgv, '--experimental-sqlite', '--no-warnings', fileURLToPath(import.meta.url), ...process.argv.slice(2)];
    process.exitCode = spawnSync(process.execPath, args, { stdio: 'inherit' }).status ?? 1;
}
else {
    try {
        main(process.argv.slice(2));
    }
    catch (e) {
        if (!(e instanceof UsageError))
            throw e;
        console.error(`open-told: ${printable(e.message)}\nTry: open-told --help`);
        process.exitCode = 2;
    }
}
