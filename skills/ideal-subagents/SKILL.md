---
name: ideal-subagents
description: Explain, configure, or inspect the Ideal Subagents BB plugin, which shows spawned subagents, workflow workers, reasoning traces, and tool calls in BB's thread side panel.
---

# Ideal Subagents Plugin

The `ideal-subagents` plugin (`bb-plugin-ideal-subagents`) displays subagents and workflow runs spawned inside a BB thread in three native surfaces:

1. **Thread Info tab -> Subagents section:** Foldable list of top-level subagents and workflows with a status icon (running, done, failed, unknown; the same icon everywhere), step/worker counts, how long each ran and when it ended. Hidden when the thread has 0 subagents.
2. **Pinned thread card -> Subagents section:** The same list, four agents until expanded. Turned off with `showInThreadContextCard`.
3. **Right side panel -> Subagents tab:** Full inspector showing subagent switcher pills, drill-down into workflow workers and depth 2-3 nested subagents, then every turn of the agent in order (a later message to it begins another; several are counted in the header and fold one by one): its collapsible `Task prompt` or `Follow-up prompt`, activity drawn like bb's own timeline (open while the agent works, folded to `Worked for …` once it finishes), and the Markdown final output. A click on an agent in the thread itself, or in bb's strip of background work above the composer, opens it here.

## Settings

```sh
bb plugin config ideal-subagents
bb plugin config ideal-subagents set showInThreadContextCard true
bb plugin config ideal-subagents set autoExpandThinking none # none | latest | all
```

## RPC Inspection (CLI)

```sh
bb plugin rpc call ideal-subagents listSubagents --input-file <(printf '{"threadId":"thr_..."}') --json
bb plugin rpc call ideal-subagents getSubagentDetail --input-file <(printf '{"threadId":"thr_...","subagentId":"..."}') --json
```

## Supported Providers & Boundaries

- **Native BB events (`claude-code`, `codex`, `cursor`, `grok`, `pi`, future providers):** Reads `delegation`, agent/workflow `backgroundTask`, and `parentToolCallId` events through `bb.sdk.threads.events.list`. Excludes `local_bash` shell commands and groups multi-turn persistent `childRef` delegations, and runs resumed under the same `familyId`, into one logical card with a turn for each. A background agent stays `running` until its own `backgroundTask` ends; the launching tool call completes at once and says nothing about the outcome. An interrupted turn (`turn/completed`) ends every other running agent as failed.
- **Task prompts:** bb's events leave them out. For `claude-code` the first one is read from `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/*/<session>/subagents/agent-<id>.jsonl` on the thread's host, later ones from the `SendMessage` calls. Codex encrypts its own, so they are not shown.
- **Antigravity (`acp-antigravity` & `agy`):** Reads `~/.gemini/antigravity-cli/brain/<providerThreadId>/.system_generated/` on the thread's host (`invoke_subagent` transcripts + `run_workflow` task logs and worker transcripts). Ignores async `run_command` logs.
- **OpenCode (`acp-opencode`):** Reads `~/.local/share/opencode/opencode.db` read-only via Node's built-in `node:sqlite`.
- **Kimi Code (`acp-kimi-code`):** Probes `KIMI_CODE_HOME`, `~/.kimi-code`, and `~/.kimi` session subagent logs.
- **ZCode (`acp-zcode-cli`):** Reads `ZCODE_HOME` / `~/.zcode/cli/agents/<providerThreadId>/agent_*` (`metadata.json`, `output.txt`, `task.output`) on the thread's host, including nested `sess_subagent_*` children.
- Read-only inspection only; does not kill or message subagents, and does not duplicate BB's native `Child threads` (`bb thread spawn`).
