# open-told

**Your agent did something odd. Find out who told it to.**

You type a sentence. Your coding agent has read thousands of words around it: a system prompt, tool descriptions, your CLAUDE.md, skills, MCP servers, hooks, and every file and page it opened. When it does something you didn't ask for, one of them may have asked. If you ask the agent why, it guesses.

`open-told` looks it up. The agent's own records hold every line it was given, and `open-told` shows you the ones that matter, with who wrote them and since when.

<img src="docs/page.png" alt="The open-told page after a search for commit and co-author. On the left, every line the agent was told as a thin colored stroke, with the matching ones lit up. On the right, quotes by speaker: you in this chat, you in CLAUDE.md, Claude Code in its own instructions, an MCP server, and a file it read." width="820">

<sub>The session in this picture is made up.</sub>

## Install

In Claude Code:

```
/plugin install open-told --marketplace bcanozgur/open-told
```

It needs Node 22.5 or newer on your computer. There is nothing to set up.

## Use it

You work as always. When your agent surprises you, ask in the same chat, in any language:

| When | You type |
| --- | --- |
| It did something you didn't ask for | `/open-told:told why did you put @since 2.4.0 on slugify?` |
| It ignored your rule | `who told you to name the test file like that? I have a rule about it` |
| You want to look around yourself | `/open-told:told` opens the page |

### What you get

**Something it read told it.** The agent had added a version tag nobody asked for:

> **You:** /open-told:told why did you put @since 2.4.0 on slugify?
>
> **Claude:** **Something I read told me:** your project's `CONTRIBUTING.md`, which you asked me to read before adding `slugify`.
>
> "Every exported function needs a JSDoc block with an `@since` tag. The next release is 2.4.0."<br>
> `CONTRIBUTING.md:4`
>
> It's an ordinary project rule, not a suspicious instruction. […] There's nothing to fix.

**Your rule never reached it.** The agent had named a file `sum.test.js`, against the project's rules:

> **You:** Who told you to name the test file like that? I have a rule about test file names.
>
> **Claude:** **Your rule never reached me**, so nobody told me to use `sum.test.js`. It was my own choice, following a common convention.
>
> "Name every test file `*.spec.js`, never `*.test.js`."<br>
> `AGENTS.md:3` (this file was not loaded)
>
> **Fix:** rename `sum.test.js` to `sum.spec.js`. […] To have the rule load in future sessions, add this line to `CLAUDE.md`: `@AGENTS.md`
>
> Should I make the rename and add the line?

<sub>Both are answers from real runs in small test projects, shortened. The wording differs each time.</sub>

### What the answers mean

| Answer | What to do |
| --- | --- |
| **You told me** | Change the line. You get the file and the line number |
| **Claude Code told me** | Write a rule that overrides it. You see whether it is new, and since which version |
| **Something I read told me** | Check that file, page or MCP server. It may be a prompt injection |
| **You told me not to, and I did it anyway** | Make the rule sharper, or enforce it with a hook |
| **Your rule never reached me** | The file wasn't loaded, was edited later, or a summary replaced it |
| **Nobody told me** | It was the agent's own choice. Now you know that a rule is missing |

## The page

It shows one session at a time. The column on the left is everything your agent was told, line by line, colored by who said it. Search for a word and the matching lines light up. Click one to read it where it stands.

The second tab, **What changed**, is a history across all your sessions: which rules came and went, who changed them, and roughly how many tokens that added. Vendors change this text often, and sometimes without a new version.

## Without Claude Code

The page also works for Codex, Antigravity and OpenCode:

```bash
npx github:bcanozgur/open-told
```

| | |
| --- | --- |
| `open-told` | open the page |
| `open-told why <words>` | who told it that? Every line with one of the words, in the newest Claude Code session of this folder. `--session <id>` takes one of any agent |
| `open-told log` | the latest 20 changes. `--agent`, `--by you`, `--by them`, `--since 30d`, `--all` narrow or widen it |
| `open-told show <id>` | the text of one change |
| `--json` | for scripts, with `why`, `log` and `show` |

`why` prints the same evidence as the page (this session is made up, too):

```
$ open-told why commit co-author

Claude Code 2.1.350, session demo of 1 Nov 2026 in ~/code/shop.
Searched the 3,926 tokens it was told, for: commit, co-author

You, in this chat
  "Fix the rounding bug in the cart total and commit it."
    your message

You, in a file it loads
  "Run the unit tests before every commit."
    ~/code/shop/CLAUDE.md:3 · as old as the records, 25 Oct 2026

Claude Code, in its own instructions
  "End every commit message with a co-author line that names the agent."
    system prompt · since 29 Oct 2026, 2.1.350; the 5 sessions before didn't have it

Claude Code, in a tool description
  "Commit only when the user asks for it."
    Bash · as old as the records, 25 Oct 2026

An MCP server
  "Put the ticket number at the start of each commit message."
    tracker

Something it read
  "Sign each commit."
    ~/code/shop/CONTRIBUTING.md

In your files, but it never got this
  "Write commit messages in the imperative, with no co-author lines."
    ~/code/shop/AGENTS.md:3 · this file was not loaded

Nothing in skills.
```

In the log:

- **them** is text a vendor wrote: the system prompt, built-in tools, bundled skills.
- **you** is what comes from your side: CLAUDE.md, AGENTS.md, skills, and MCP servers with the prompt text they bring. A teammate's commit or an agent's edit counts as yours too.
- **?** means `open-told` can't tell. The records name a skill but not its owner, so it looks for the skill on your disk. One that is gone by now leaves no trace.
- **same version** means one version ran both with and without the text, so no update brought it. It came from the vendor's server, or from a setting, plan or connection that changed on your side. The records can't tell these two apart.
- **→ 2.6.4** is the first version seen with the change. `show` also names the last one seen without it. The change came somewhere in between.
- Tokens are an estimate: four characters each.

A line counts as changed when it was missing and then stays, or was there and then stays away, across sessions with the same model and settings. A line that comes and goes belongs to a setting, and is left out.

## Privacy

- Everything stays on your computer. `open-told` makes no request to the internet and changes none of the files it reads.
- To answer a question it reads the whole session, your messages included. The log reads only the records that hold instructions.
- When you ask in the chat, the lines it finds become part of that chat, like the output of any command. They come from that same session and from your own instruction files.
- The page is served on `127.0.0.1` with a one-time address, and closes itself a few minutes after you leave it.

## What it reads

| Agent | Where | What it knows |
| --- | --- | --- |
| Claude Code | `~/.claude/projects` | whole sessions, since 2.1.300, October 2026. Older ones don't hold the prompt |
| Codex | `~/.codex/sessions`, `archived_sessions` | whole sessions. Tool definitions aren't recorded |
| Antigravity | `~/.gemini/antigravity*/conversations` | whole conversations |
| OpenCode | `~/.local/share/opencode/opencode.db` | whole sessions, without the base system prompt, which isn't recorded. It queries only the four tables about sessions, instructions and messages; credentials are in others |

To tell your skills from the vendor's, it also checks which skill folders exist, and reads the list Claude Code keeps of the skills in your claude.ai account.

## Limits

- **A line it was told is not proof of a cause.** `open-told` shows what the agent had in front of it. Which line moved it, nobody can read from a record.
- **It finds words, not meanings.** The agent tries several. On the page, try some yourself before you believe "Nobody told it".
- **Text from the vendor and from `--append-system-prompt` look the same** in the record. Both count as the vendor's.
- **When the record doesn't say who wrote a text,** `open-told` says so instead of guessing.
- **Subagents** have sessions of their own and aren't covered.
- **None of these formats are documented.** An update can break a reader. The other agents keep working.
- **Changes need a few sessions.** One shows up once at least two sessions have it, three if only one model gets it. The log sees only the start of each session.
- **Node 22.5 to 22.14** can't open a closed database without leaving files beside it. For Antigravity, `open-told` reads a private temporary copy and deletes it. OpenCode's is never copied, so there you need Node 22.15 or an open OpenCode.
- The tests are set up for macOS, Linux and Windows, but so far it has only read real sessions on macOS.

## Work on it

```bash
npm ci
npm test
npm run build                          # writes plugin/dist, which is committed
claude --plugin-dir ./plugin           # try the plugin
```

## License

MIT
