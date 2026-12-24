import { settle, traceOf } from '../trace.js';
import { readAntigravityTrace } from './antigravity.js';
import { readCodexTrace } from './codex-trace.js';
import { readOpencodeTrace } from './opencode.js';
/** A session of an agent other than Claude Code, from start to end. If only its start can be read, that. */
export function readWhole(s, home, env) {
    try {
        if (s.agent === 'codex' && s.record)
            return readCodexTrace(s.record, s, home, env);
        if (s.agent === 'antigravity' && s.record)
            return readAntigravityTrace(s.record, s);
        if (s.agent === 'opencode')
            return readOpencodeTrace(s, home, env);
    }
    catch {
        // The formats aren't documented. When one changes, the start is better than nothing.
    }
    return settle(traceOf(s), [s]);
}
