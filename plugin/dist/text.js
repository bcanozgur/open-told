/** Flattens a JSON schema to "path: value" lines, so adding one option is one added line. */
function schemaLines(value, path, out) {
    if (Array.isArray(value)) {
        if (!value.length)
            out.push(`${path}: []`);
        for (const v of value)
            schemaLines(v, `${path}[]`, out);
    }
    else if (value !== null && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) {
            // "properties" repeats at every level and says nothing
            const next = k === 'properties' && typeof v === 'object' ? path : path ? `${path}.${k}` : k;
            schemaLines(v, next, out);
        }
    }
    else {
        for (const line of String(value).split('\n'))
            out.push(`${path}: ${line}`);
    }
}
/** A tool definition as lines: its description, then its parameters. */
export function toolText(description, schema) {
    const out = [];
    if (schema && typeof schema === 'object')
        schemaLines(schema, '', out);
    return [description, ...out].join('\n');
}
/**
 * Prompt text is shown in a terminal, and MCP servers and repositories write parts of it.
 * Escape sequences and other control characters must not reach the terminal.
 */
export function printable(s) {
    // eslint-disable-next-line no-control-regex
    return s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
}
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Replaces what differs from session to session (paths, ids, dates), so only real edits are left. */
export function normalizer(home, project) {
    const roots = [project, home].filter((p) => p.length > 1).sort((a, b) => b.length - a.length);
    const places = roots.length ? new RegExp(roots.map(escapeRe).join('|'), 'g') : null;
    return (line) => {
        let s = line.trim();
        if (places)
            s = s.replace(places, '~');
        return s
            .replace(/(?:\/private)?\/(?:tmp|var\/folders)\/[^\s"'`)>,]*/g, '<tmp>')
            .replace(/~\/[^\s"'`)>,;]*/g, '<path>')
            .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
            .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{10,}\b/gi, '<id>')
            .replace(/\b\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+Z?)?\b/g, '<date>')
            .replace(/\b\d{5,}\b/g, '<n>')
            .replace(/\s+/g, ' ');
    };
}
/** Rough size: about four characters a token for English prompt text. */
export const tokens = (chars) => Math.round(chars / 4);
