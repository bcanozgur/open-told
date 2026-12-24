import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseJson } from '../files.js';
import { called, CHAT, oneLine, textOf } from '../trace.js';
import { agentsFile, codexLines, skills } from './codex.js';
const APP = { origin: 'prompt', who: 'them', name: 'reminder' };
/** Codex's own notes to the model. Anything else in that place can also come from a hook or a plugin. */
const THEIRS = /^\s*(?:<(?:permissions instructions|collaboration_mode|app-context|plugins_instructions|apps_instructions|skills_instructions|multi_agent\w*|model_switch|turn_aborted|recommended_plugins|codex_\w+|external_codex\w+|tools|image_resize_notice|personality_spec|environment_context|user_action)\b|## Memory\n|You are (?:\`\/root|Codex)|Approved command prefix)/;
/** Everything a Codex session was told, from start to end. */
export function readCodexTrace(path, s, home = homedir(), env = process.env) {
    const globalPath = join(env.CODEX_HOME || join(home, '.codex'), 'AGENTS.md');
    const globalText = existsSync(globalPath) ? readFileSync(globalPath, 'utf8') : '';
    const configPath = join(env.CODEX_HOME || join(home, '.codex'), 'config.toml');
    const config = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
    /** `developer_instructions` in your settings arrive among Codex's own notes. */
    const isConfigured = (text) => {
        // The rest may have been edited since; how it begins is enough.
        const line = text.split('\n').map((l) => l.trim()).find((l) => l.length > 20);
        return line !== undefined && config.includes(line);
    };
    const pieces = new Map();
    const calls = new Map();
    let [end, knowsFiles] = [s.time, s.recorded.includes('file')];
    const add = (source, text, time) => {
        if (!text.trim())
            return;
        const key = [source.origin, source.name, source.path, text.trim()].join('\u0000');
        const had = pieces.get(key);
        if (had)
            had.still = true;
        else
            pieces.set(key, { ...source, text: text.trim(), time, still: true });
    };
    const instructions = (text, dir, time) => {
        knowsFiles = true;
        // The global file comes first and shares one text with the project's.
        const [first = '', ...rest] = text.split(/\n*^--- project-doc ---$\n*/m);
        const start = first.trim().split('\n')[0];
        const isGlobal = rest.length > 0 || (start !== '' && globalText.includes(start) && !existsSync(join(dir, 'AGENTS.md')));
        const file = (path) => ({ origin: 'file', who: 'you', name: 'AGENTS.md', path });
        add(file(isGlobal ? globalPath : join(dir, 'AGENTS.md')), first, time);
        if (rest.length)
            add(file(join(dir, 'AGENTS.md')), rest.join('\n\n'), time);
    };
    codexLines(path, (line) => {
        const o = parseJson(line);
        const p = o?.payload;
        if (!p || typeof p !== 'object')
            return true;
        const time = Date.parse(o.timestamp) || end;
        end = Math.max(end, time);
        if (o.type === 'session_meta')
            add({ origin: 'prompt', who: 'them', name: 'system prompt' }, textOf(p.base_instructions?.text), time);
        else if (o.type === 'turn_context' && typeof p.user_instructions === 'string')
            instructions(p.user_instructions, s.project, time);
        else if (o.type === 'compacted') {
            for (const piece of pieces.values())
                if (piece.origin === 'chat' || piece.origin === 'seen')
                    piece.still = false;
            add({ origin: 'summary', who: 'agent', name: 'its own summary' }, textOf(p.message), time);
        }
        else if (o.type === 'world_state') {
            if ('agents_md' in (p.state ?? {}))
                knowsFiles = true;
            if (typeof p.state?.agents_md?.text === 'string')
                instructions(p.state.agents_md.text, s.project, time);
            if (typeof p.state?.host_skills?.body === 'string')
                for (const i of skills(p.state.host_skills.body))
                    add({ origin: 'skill', who: i.name.includes(':') ? 'other' : (i.who ?? null), name: i.name }, i.text, time);
        }
        else if (o.type === 'response_item') {
            if (p.type === 'message' && p.role !== 'assistant') {
                for (const block of Array.isArray(p.content) ? p.content : []) {
                    const text = typeof block?.text === 'string' ? block.text : '';
                    const agents = agentsFile(text);
                    if (agents)
                        instructions(agents.text, agents.dir || s.project, time);
                    else if (THEIRS.test(text))
                        add(APP, text, time);
                    else if (p.role === 'developer' && isConfigured(text))
                        add({ origin: 'file', who: 'you', name: 'config.toml', path: configPath }, text, time);
                    else if (p.role === 'developer')
                        add({ origin: 'prompt', who: null, name: oneLine(text, 40) }, text, time);
                    else if (/^\s*(?:<\/?image\b|\[Request interrupted|<local-command)/.test(text))
                        add(APP, text.replace(/^\s*<\/?image\b[^>]*>\s*$/, ''), time);
                    else if (/^\s*<task-notification/.test(text))
                        add({ origin: 'seen', who: 'other', name: 'a background task' }, text, time);
                    else if (/^\s*<subagent_notification/.test(text))
                        add({ origin: 'seen', who: 'other', name: 'another agent' }, text, time);
                    else if (/^\s*<skill>/.test(text))
                        add({ origin: 'skill', who: null, name: /<name>([^<]+)/.exec(text)?.[1] ?? 'a skill' }, text, time);
                    else
                        add(CHAT, text, time);
                }
            }
            else if (p.type === 'agent_message')
                add({ origin: 'seen', who: 'other', name: 'another agent' }, textOf(p.content), time);
            else if (/_call$/.test(p.type ?? '')) {
                const input = parseJson(String(p.arguments ?? '')) ?? {};
                const command = input.cmd ?? (typeof p.input === 'string' ? p.input : undefined);
                calls.set(p.call_id, called(String(p.name ?? p.type), command ? { command } : input));
            }
            else if (/_call_output$/.test(p.type ?? '')) {
                const output = parseJson(typeof p.output === 'string' ? p.output : '') ?? p.output;
                add(calls.get(p.call_id) ?? { origin: 'seen', who: 'other', name: 'a tool' }, typeof output === 'string' ? output : textOf(output?.output ?? output?.content ?? output) || (typeof p.output === 'string' ? p.output : ''), time);
            }
        }
        return true;
    });
    return {
        agent: 'codex', session: s.session ?? '', project: s.project, surface: s.surface, version: s.version, model: s.model, start: s.time, end, whole: true, knowsFiles,
        pieces: [...pieces.values()].sort((a, b) => a.time - b.time),
    };
}
