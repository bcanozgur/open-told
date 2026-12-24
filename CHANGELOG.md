# Changelog

## 0.2.0 · unreleased

open-told now answers a question: who told your agent to do that?

- **A Claude Code plugin.** `/open-told:told`, or just asking "who told you to do that?", makes the agent look it up in the session record and answer with quotes. Nothing to install from npm.
- **A page.** `open-told` opens it: everything a session was told, in order, colored by who said it, and searchable.
- **`open-told why <words>`** prints the same evidence in a terminal.
- It reads whole sessions of all four agents, with your messages, hooks, loaded skills and what the agent read. It also finds rules in your files that the session never got.
- The log now also has the AGENTS.md changes of Codex sessions that sent the file as a message, and sessions with an output style.
- The list of changes moved from `open-told` to `open-told log`.

## 0.1.0 · unreleased

First version: `open-told` and `open-told show`, for Claude Code, Codex, Antigravity and OpenCode. Not on npm yet.
