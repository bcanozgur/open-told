import { readAntigravity } from './antigravity.ts';
import { readClaude } from './claude.ts';
import { readCodex } from './codex.ts';
import { readOpencode } from './opencode.ts';
import type { Agent, ReadOptions, ReadResult } from '../types.ts';

export const readers: Record<Agent, (options: ReadOptions) => ReadResult> = {
  'claude-code': readClaude,
  codex: readCodex,
  antigravity: readAntigravity,
  opencode: readOpencode,
};

export const agents = Object.keys(readers) as Agent[];
