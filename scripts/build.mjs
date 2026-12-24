// Builds the plugin folder. It is committed: a plugin is installed by copying it, with nothing run.
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const at = (path) => new URL(path, root);
const dist = 'plugin/dist/';

rmSync(at(dist), { recursive: true, force: true });
const tsc = spawnSync(process.execPath, [fileURLToPath(at('node_modules/typescript/bin/tsc')), '-p', 'tsconfig.build.json'], { cwd: root, stdio: 'inherit' });
if (tsc.status !== 0) process.exit(tsc.status ?? 1);
cpSync(at('src/page'), at(dist + 'page'), { recursive: true });

// The only dependency comes along, so an installed plugin needs no node_modules.
const license = readFileSync(at('node_modules/fzstd/LICENSE'), 'utf8').trim();
writeFileSync(at(dist + 'fzstd.js'), `/*! fzstd\n${license}\n*/\n` + readFileSync(at('node_modules/fzstd/esm/index.mjs'), 'utf8'));
const codex = at(dist + 'readers/codex.js');
const code = readFileSync(codex, 'utf8');
if (!code.includes("from 'fzstd'")) throw new Error('codex.js no longer imports fzstd: update scripts/build.mjs');
writeFileSync(codex, code.replace("from 'fzstd'", "from '../fzstd.js'"));
