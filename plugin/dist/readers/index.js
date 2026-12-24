import { readAntigravity } from './antigravity.js';
import { readClaude } from './claude.js';
import { readCodex } from './codex.js';
import { readOpencode } from './opencode.js';
export const readers = {
    'claude-code': readClaude,
    codex: readCodex,
    antigravity: readAntigravity,
    opencode: readOpencode,
};
export const agents = Object.keys(readers);
