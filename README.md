# Ideal Subagents (`bb-plugin-ideal-subagents`)

A [bb](https://getbb.app) plugin that shows what every subagent in a thread is doing: its current status, its activity and its result, styled like the thread itself.

Based on [Subagents Inspector](https://github.com/aggracer55/bb-plugin-subagents-inspector) by aggracer55 (MIT).

## What you get

- **One status everywhere.** The thread card, the Info tab and the Subagents tab use the same icon: running, done, failed or unknown. A background agent stays running until its own task ends, not when the call that launched it returns.
- **Result first.** Once an agent finishes, its activity folds under "Worked for …" and the final output is what you see. Unfold it for thoughts, commands and messages, drawn like bb's own timeline.
- **Click an agent in the thread** to open it in the Subagents tab instead of expanding it in place.
- **Comment on an agent's text.** Selecting it opens bb's selection menu with the actions of your other plugins, and plugins that look for assistant messages on the page find it too.
- **Workflows and nested subagents** open from their parent, with a filter for long worker lists.
- **Thread card and Info tab** list the agents with how long each worked and how long ago it ended ("1h 19m · 2h ago"), four or five at a time with "N more" for the rest.

Everything stays hidden in threads without subagents. The plugin only reads; it never stops or messages an agent.

## Where the data comes from

| Provider | Source |
| --- | --- |
| Claude Code, Codex, Cursor, Grok, Pi and other native providers | bb's own thread events |
| Antigravity (`acp-antigravity`, `agy`) | transcripts, messages and workflow logs under `~/.gemini/antigravity-cli/brain` |
| OpenCode (`acp-opencode`) | `~/.local/share/opencode/opencode.db`, read-only |
| Kimi Code (`acp-kimi-code`) | `KIMI_CODE_HOME`, `~/.kimi-code` or `~/.kimi` |
| ZCode (`acp-zcode-cli`) | `ZCODE_HOME` or `~/.zcode` |

Files are read on the machine the thread runs on, including enrolled remote hosts.

## Settings

Settings → Installed plugins → Ideal Subagents, or `bb plugin config ideal-subagents`:

| Key | Default | Effect |
| --- | --- | --- |
| `showInThreadContextCard` | `true` | List subagents in the thread card |
| `autoExpandThinking` | `none` | Open thoughts by default: `none`, `latest` or `all` |

## What relies on bb internals

bb has no public API for these three, so an update of bb may break them without affecting the rest:

- Clicks on an agent in the thread are recognised by the `data-timeline-row-id` of its row (`VisibleThread.tsx`).
- The selection menu is opened through a callback read from React's data on the thread's newest message (`AgentMessage.tsx`). Actions that take the selected text get the agent's; those that act on a message as a whole, like "Reply in side chat" and "Trace this turn", get that newest message of the thread instead.
- The icon and the arrow in the section heading are passed as part of its label, which bb types as plain text (`SubagentsSection.tsx`).

## Install

```sh
bb plugin install https://github.com/idealatom/bb-plugin-ideal-subagents.git
```

## Develop

```sh
npm install
npm run typecheck
npm test
npm run build
bb plugin install .
```
