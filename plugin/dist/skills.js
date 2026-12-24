import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJson } from './files.js';
/** Skills of a claude.ai account carry this prefix in Claude Code, whether Anthropic or you made them. */
const ACCOUNT = 'anthropic-skills:';
/**
 * Whose a skill is. The records only hold names, so this looks at where the skill lies on disk.
 * Undefined when it lies nowhere: it ships inside the agent, or it is gone by now.
 */
export function skillOwners(home, claudeRoot = join(home, '.claude')) {
    const account = new Map();
    const synced = join(claudeRoot, 'skills', 'synced');
    for (const dir of existsSync(synced) ? readdirSync(synced) : []) {
        const manifest = join(synced, dir, 'manifest.json');
        if (!existsSync(manifest))
            continue;
        for (const s of parseJson(readFileSync(manifest))?.skills ?? []) {
            const maker = s?.creatorType ?? s?.source;
            if (s?.name && maker)
                account.set(s.name, String(maker).startsWith('anthropic') ? 'them' : 'you');
        }
    }
    const mine = [claudeRoot, join(home, '.agents'), join(home, '.config', 'opencode')];
    const found = new Map();
    return (name, project) => {
        if (name.startsWith(ACCOUNT))
            return account.get(name.slice(ACCOUNT.length));
        if (name.includes(':'))
            return 'you'; // from a plugin you installed
        const key = project + '\u0000' + name;
        if (!found.has(key)) {
            const folders = [...mine, ...['.claude', '.agents', '.opencode'].map((d) => join(project, d))];
            const onDisk = folders.some((d) => existsSync(join(d, 'skills', name)) || existsSync(join(d, 'skill', name)));
            found.set(key, onDisk ? 'you' : account.get(name));
        }
        return found.get(key);
    };
}
/** A skill the newest sessions still list, though it lies nowhere on disk, ships inside the agent. */
export function settleOwners(snapshots) {
    const newest = new Map();
    for (const s of [...snapshots].sort((a, b) => b.time - a.time)) {
        const list = newest.get(s.surface) ?? [];
        newest.set(s.surface, list);
        if (list.length < 3 && s.recorded.includes('skill'))
            list.push(s);
    }
    const bundled = new Set();
    for (const s of [...newest.values()].flat())
        for (const i of s.items)
            if (i.kind === 'skill' && !i.who && !i.name.startsWith(ACCOUNT))
                bundled.add(i.name);
    for (const s of snapshots)
        for (const i of s.items)
            if (i.kind === 'skill' && !i.who && bundled.has(i.name))
                i.who = 'them';
}
