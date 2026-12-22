# open-told

**A git log for what your coding agents are told.**

Before you type a word, your coding agent has already read thousands of words: a system prompt, tool descriptions, your CLAUDE.md or AGENTS.md, a list of skills. That text changes, sometimes without a new version and rarely with a note. `open-told` shows what changed, when, who changed it and roughly how many tokens it added.

<img src="docs/list.svg" alt="open-told lists changes by day. For each: an id, the agent, whose text it is (you or them), what changed, tokens, and the version it came with or 'same version'." width="820">

`open-told show` prints one change in full. For a rule that got a new wording, it marks the words that changed:

<img src="docs/show.svg" alt="open-told show 27d3565: a rule about deleting files, from version 2.1.340 to 2.1.351, with the old words struck through in red and the new ones in green." width="820">

<sub>The changes in these examples are made up.</sub>

It works on the records these agents already keep on your computer, so it shows your history the first time you run it. It changes nothing and sends nothing.

## Use

Needs Node 22.5 or newer. It isn't on npm yet, so run it from GitHub:

```bash
npx github:bcanozgur/open-told
```

Or install it, to have the `open-told` command:

```bash
npm install -g github:bcanozgur/open-told
```

| | |
| --- | --- |
| `open-told` | the latest 20 changes |
| `open-told show <id>` | the text of one change |
| `--agent <name>` | only `claude-code`, `codex`, `antigravity` or `opencode` |
| `--by you`, `--by them` | only your changes, or only the vendor's |
| `--since 30d`, `--since 2026-12-01` | everything from then on |
| `--all` | every change, small ones included: a few words from a vendor, everyday edits to your own files |
| `--json` | for scripts |

## How to read it

- **them** is text a vendor wrote: the system prompt, built-in tools, bundled skills.
- **you** is what comes from your side: CLAUDE.md, AGENTS.md, skills, and MCP servers with the prompt text they bring. A teammate's commit or an agent's edit counts as yours too.
- **?** means `open-told` can't tell. The records name a skill but not its owner, so it looks for the skill on your disk. One that is gone by now leaves no trace.
- **same version** means one version ran both with and without the text, so no update brought it. It came from the vendor's server, or from a setting, plan or connection that changed on your side. The records can't tell these two apart.
- **→ 2.6.4** is the first version seen with the change. `show` also names the last one seen without it. The change came somewhere in between.
- Tokens are an estimate: four characters each.

A line counts as changed when it was missing and then stays, or was there and then stays away, across sessions with the same model and settings. A line that comes and goes belongs to a setting, and is left out.

## What it reads

| Agent | Where | Since |
| --- | --- | --- |
| Claude Code | `~/.claude/projects` | 2.1.300, October 2026. Older sessions don't hold the prompt |
| Codex | `~/.codex/sessions`, `archived_sessions` | as far back as your sessions go. Tool definitions aren't recorded |
| Antigravity | `~/.gemini/antigravity*/conversations` | as far back as your conversations go |
| OpenCode | `~/.local/share/opencode/opencode.db` | the first version that records instructions. The base system prompt isn't recorded |

To tell your skills from the vendor's, it also checks which skill folders exist, and reads the list Claude Code keeps of the skills in your claude.ai account.

Your messages are in the same files. `open-told` skips them and keeps only the records that hold instructions. In OpenCode's database, which also holds credentials, it queries the three tables about sessions and instructions and no others.

## Limits

- **None of these formats are documented.** An update can break a reader. The other agents keep working, and the output says which one couldn't be read.
- **It sees the start of each session.** Text that arrives halfway through is missed, and so are subagents.
- **It needs a few sessions.** A change shows up once at least two sessions have it, three if only one model gets it.
- **Node 22.5 to 22.14** can't open a closed database without leaving files beside it. For Antigravity, `open-told` reads a private temporary copy and deletes it. OpenCode's is never copied, so there you need Node 22.15 or an open OpenCode.
- The tests pass on macOS, Linux and Windows, but so far it has only read real sessions on macOS.

## License

MIT
