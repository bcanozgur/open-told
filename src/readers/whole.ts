import { settle, traceOf, type Trace } from '../trace.ts';
import type { Snapshot } from '../types.ts';
import { readAntigravityTrace } from './antigravity.ts';
import { readCodexTrace } from './codex-trace.ts';
import { readOpencodeTrace } from './opencode.ts';

/** A session of an agent other than Claude Code, from start to end. If only its start can be read, that. */
export function readWhole(s: Snapshot, home: string, env: Record<string, string | undefined>): Trace {
  try {
    if (s.agent === 'codex' && s.record) return readCodexTrace(s.record, s, home, env);
    if (s.agent === 'antigravity' && s.record) return readAntigravityTrace(s.record, s);
    if (s.agent === 'opencode') return readOpencodeTrace(s, home, env);
  } catch {
    // The formats aren't documented. When one changes, the start is better than nothing.
  }
  return settle(traceOf(s), [s]);
}
