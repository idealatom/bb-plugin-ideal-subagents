<div align="center">

# Ideal Subagents

**Subagents in [bb](https://getbb.app) you can actually watch.**

</div>

On its own, bb shows subagents as a folded line in the thread. This plugin gives them a place in the side panel, much like Claude Code and Codex do in their own apps: who is running, what each one is doing right now, and what it came back with.

<table>
  <tr>
    <th width="50%">bb on its own</th>
    <th>With Ideal Subagents</th>
  </tr>
  <tr>
    <td valign="top"><img src="screenshots/without.png" alt="A bb thread without the plugin: all that shows of four subagents is one grey line, Ran 4 subagents, 1 error"></td>
    <td valign="top"><img src="screenshots/with.png" alt="The side panel with the plugin: a list of agents, and one of them at work with its thoughts, edits and a failed test run"></td>
  </tr>
  <tr>
    <td valign="top">Four agents, one line. To see what one is doing, you unfold the line, then the agent, and its log opens in the middle of your conversation.</td>
    <td valign="top">The same thread at the same moment. Every agent has its own live view, and the conversation stays where it is.</td>
  </tr>
</table>

## Install

```sh
bb plugin install https://github.com/idealatom/bb-plugin-ideal-subagents.git
```

Threads without subagents look the same as before. The plugin only reads: it never stops or messages an agent.

## What you get

### Every agent at a glance

The thread card and the Info tab list the agents with one status icon, how long each worked and how long ago it ended. A background agent stays running until its own task ends, not when the call that launched it returns.

<table>
  <tr>
    <th width="34%">Thread card</th>
    <th>Info tab</th>
  </tr>
  <tr>
    <td valign="top"><img src="screenshots/card.png" alt="The thread card with seven subagents, two of them running"></td>
    <td valign="top"><img src="screenshots/info.png" alt="The Info tab with the same subagents, their steps and tokens"></td>
  </tr>
</table>

### One click from the thread

Click an agent in the thread to open it in the Subagents tab, instead of expanding it in place. The "Running background agent" strip above the composer opens it too. While it works, you see its thoughts, commands and messages as they come.

An agent that got another message after its report, as a reviewer does on a second round, shows each turn in order: what it was told, what it did and what it came back with. The header counts the turns, and each one folds.

<img src="screenshots/overview.png" alt="A bb thread with four subagents on the left, and the Subagents tab on the right showing one of them at work: its thoughts, edits and a failed test run" width="100%">

### Result first, workers one level down

<table>
  <tr>
    <th width="50%">A finished agent</th>
    <th>A workflow</th>
  </tr>
  <tr>
    <td valign="top"><img src="screenshots/result.png" alt="A finished subagent: its activity is folded and its final answer is shown in full"></td>
    <td valign="top"><img src="screenshots/workflow.png" alt="A running workflow with a list of seven workers and a filter"></td>
  </tr>
  <tr>
    <td valign="top">Its activity folds under "Worked for …", and the final answer is what you see. Copy it or open it in a tab of its own.</td>
    <td valign="top">Workers and nested subagents open from their parent. Long lists get a filter.</td>
  </tr>
</table>

## Supported agents

| Provider | Where the data comes from |
| --- | --- |
| Claude Code | bb's own thread events, and the task prompt from the agent's transcript under `CLAUDE_CONFIG_DIR` or `~/.claude` |
| Codex, Cursor, Grok, Pi and other native providers | bb's own thread events, which leave out the task prompt (Codex keeps it encrypted) |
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

## Development

```sh
npm install
npm run typecheck
npm test
npm run build
bb plugin install .
```

<details>
<summary>What relies on bb internals</summary>

bb has no public API for these three, so an update of bb may break them without affecting the rest:

- Clicks on an agent in the thread are recognised by the `data-timeline-row-id` of its row (`VisibleThread.tsx`).
- An agent's line in the strip above the composer is recognised by its label and title, and made to look clickable (`VisibleThread.tsx`).
- The icon in the section heading is passed as part of its label, which bb types as plain text (`SubagentsSection.tsx`).

</details>

## Credits

Based on [Subagents Inspector](https://github.com/aggracer55/bb-plugin-subagents-inspector) by aggracer55. [MIT license](LICENSE).
