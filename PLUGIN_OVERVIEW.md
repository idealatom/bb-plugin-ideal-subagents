Agents hand work to subagents, and bb folds all of it into one line of the thread. With this plugin each subagent gets a view of its own, beside the conversation.

## What you get

- **A list with live status.** The thread card and the Info tab show each agent as running, done or failed, with how long it worked and how long ago it ended.
- **A Subagents tab.** Open an agent to follow its thoughts, commands, edits and messages as they come. Once it finishes, the activity folds away and its final answer is what you see. An agent that was sent another message shows every turn, each with its own answer.
- **One click from the thread.** Clicking a subagent in the conversation opens it in the tab instead of unfolding it in place. So does the "Running background agent" strip above the composer.
- **Workflows and nested subagents.** Workers open from their parent, and long lists have a filter.

## Supported agents

Claude Code, Codex and any other provider that reports its subagents to bb. Antigravity is read from its own files on the machine the thread runs on.

OpenCode, Kimi Code and ZCode are read from their files too, but so far they are tested with sample data only.

## Good to know

- It only reads: it never stops or messages an agent.
- It needs no account and no external service.
- It needs bb 0.52 or later.
- Threads without subagents look the same as before.

Based on [Subagents Inspector](https://github.com/aggracer55/bb-plugin-subagents-inspector) by aggracer55, under the MIT license.
