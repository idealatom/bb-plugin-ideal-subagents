import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import hostEntry from "../host.js";

const tempDirs: string[] = [];

function makeBrainRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "bb-subagents-host-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env["AGY_APP_DATA_DIR"];
  delete process.env["ZCODE_HOME"];
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("host.ts entry", () => {
  it("dispatches listHostSubagents and getHostSubagentDetail for agy", async () => {
    const appData = makeBrainRoot();
    process.env["AGY_APP_DATA_DIR"] = appData;
    const brainRoot = join(appData, "brain");
    const parentId = "3c184c7f-cb43-4025-a9f7-a466b7febe12";
    const subId = "f7cb57f3-1a95-401c-bc84-0b612b08fc94";

    const parentLogs = join(brainRoot, parentId, ".system_generated", "logs");
    const subLogs = join(brainRoot, subId, ".system_generated", "logs");
    mkdirSync(parentLogs, { recursive: true });
    mkdirSync(subLogs, { recursive: true });

    const subTranscript = join(subLogs, "transcript.jsonl");
    writeFileSync(
      subTranscript,
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-02T10:00:05Z",
        model: "gemini-4-hydrogen-tiered-high",
        thinking: "Checking files",
        content: "Done checking",
      }) + "\n",
      "utf8",
    );
    writeFileSync(
      join(parentLogs, "transcript.jsonl"),
      [
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          status: "DONE",
          created_at: "2026-12-02T10:00:00Z",
          tool_calls: [{ name: "invoke_subagent", args: { Role: "\"Host Reviewer\"" } }],
        }),
        JSON.stringify({
          step_index: 2,
          type: "GENERIC",
          status: "DONE",
          created_at: "2026-12-02T10:00:01Z",
          content: `{"conversationId":"${subId}","logAbsoluteUri":"file://${subTranscript}"}`,
        }),
      ].join("\n") + "\n",
      "utf8",
    );

    const harness = experimental_createHostEntryHarness(hostEntry);
    try {
      const list = await harness.experimental_call("listHostSubagents", {
        threadId: "thr_list",
        providerKind: "agy",
        providerThreadId: parentId,
      });
      expect(list.summaries).toHaveLength(1);
      expect(list.summaries[0]!.title).toBe("Host Reviewer");

      const detail = await harness.experimental_call("getHostSubagentDetail", {
        providerKind: "agy",
        providerThreadId: parentId,
        subagentId: subId,
      });
      expect(detail.detail).not.toBeNull();
      expect(detail.detail!.steps[0]!.thinking).toBe("Checking files");
    } finally {
      await harness.experimental_dispose();
    }
  });

  describe("watching a listed thread", () => {
    const parentId = "3c184c7f-cb43-4025-a9f7-a466b7febe12";
    const subId = "f7cb57f3-1a95-401c-bc84-0b612b08fc94";
    const thread = {
      threadId: "thr_watch",
      providerKind: "agy" as const,
      providerThreadId: parentId,
    };

    /** A host whose watched folders are the keys of `watched`. */
    function watchingHost() {
      const appData = makeBrainRoot();
      process.env["AGY_APP_DATA_DIR"] = appData;
      const logsOf = (id: string) =>
        join(appData, "brain", id, ".system_generated", "logs");
      const watched = new Map<string, (event: unknown) => unknown>();
      const opened: string[] = [];
      const refuse = new Set<string>();
      const harness = experimental_createHostEntryHarness(hostEntry, {
        experimental_watch: async ({ rootPath }, listener) => {
          if (refuse.has(rootPath)) throw new Error("no such folder");
          opened.push(rootPath);
          watched.set(rootPath, listener as (event: unknown) => unknown);
          return { dispose: async () => void watched.delete(rootPath) };
        },
      });
      const write = (id: string, lines: object[] = []) => {
        mkdirSync(logsOf(id), { recursive: true });
        writeFileSync(
          join(logsOf(id), "transcript.jsonl"),
          lines.map((line) => JSON.stringify(line)).join("\n"),
          "utf8",
        );
      };
      const list = (signal?: AbortSignal) =>
        harness.experimental_call("listHostSubagents", thread, { signal });
      return { harness, logsOf, watched, opened, refuse, write, list };
    }

    it("reports changed files, and nothing else a watcher says", async () => {
      const { harness, logsOf, watched, write, list } = watchingHost();
      write(parentId);
      await list();
      const report = watched.get(logsOf(parentId))!;
      await report({ kind: "watch-error", message: "transient" });
      expect(harness.experimental_getSignals()).toEqual([]);
      await report({
        kind: "changed",
        changes: [{ path: "transcript.jsonl", type: "update" }],
      });
      expect(harness.experimental_getSignals()).toEqual([
        { signal: "changed", payload: { threadId: "thr_watch" } },
      ]);
      await harness.experimental_dispose();
      expect(watched.size).toBe(0);
    });

    it("follows files that appear only after the thread was first listed", async () => {
      const { harness, logsOf, watched, opened, write, list } = watchingHost();
      await list();
      expect(watched).not.toContain(logsOf(parentId));
      write(parentId);
      await list();
      expect([...watched.keys()]).toContain(logsOf(parentId));

      write(subId);
      write(parentId, [
        {
          type: "PLANNER_RESPONSE",
          tool_calls: [{ name: "invoke_subagent", args: { Role: "Reviewer" } }],
        },
        { type: "GENERIC", content: JSON.stringify({ conversationId: subId }) },
      ]);
      await list();
      await list();
      expect([...watched.keys()]).toEqual(
        expect.arrayContaining([logsOf(parentId), logsOf(subId)]),
      );
      // Folders it already watched are left alone.
      expect(new Set(opened).size).toBe(opened.length);
      await harness.experimental_dispose();
    });

    it("keeps watching when the listing itself is cancelled", async () => {
      const { harness, logsOf, watched, write, list } = watchingHost();
      write(parentId);
      const cancelled = new AbortController();
      const listing = list(cancelled.signal);
      cancelled.abort();
      await listing.catch(() => undefined);
      await list();
      expect([...watched.keys()]).toContain(logsOf(parentId));
      await harness.experimental_dispose();
    });

    it("tries a folder again that could not be watched", async () => {
      const { harness, logsOf, watched, refuse, write, list } = watchingHost();
      write(parentId);
      refuse.add(logsOf(parentId));
      await list();
      expect([...watched.keys()]).not.toContain(logsOf(parentId));
      refuse.clear();
      await list();
      expect([...watched.keys()]).toContain(logsOf(parentId));
      await harness.experimental_dispose();
    });

    it("stops once nobody has listed the thread for a while", async () => {
      vi.useFakeTimers();
      try {
        const { harness, watched, write, list } = watchingHost();
        write(parentId);
        await list();
        await vi.advanceTimersByTimeAsync(60_000);
        await list();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(watched.size).toBeGreaterThan(0);
        await vi.advanceTimersByTimeAsync(31_000);
        expect(watched.size).toBe(0);
        await harness.experimental_dispose();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("dispatches zcode list/detail and filters cross-thread noise when watching parent agents dir", async () => {
    const zcodeHome = makeBrainRoot();
    process.env["ZCODE_HOME"] = zcodeHome;
    const agentsRoot = join(zcodeHome, "cli", "agents");
    mkdirSync(agentsRoot, { recursive: true });

    const activeWatches: Array<{
      rootPath: string;
      listener: (event: unknown) => Promise<void> | void;
    }> = [];

    const harness = experimental_createHostEntryHarness(hostEntry, {
      experimental_watch: async (options, listener) => {
        activeWatches.push({
          rootPath: options.rootPath,
          listener: listener as (event: unknown) => Promise<void> | void,
        });
        return { dispose: async () => {} };
      },
    });

    try {
      // Before the thread's folder exists, the one all threads share is watched.
      await harness.experimental_call("listHostSubagents", {
        threadId: "thr_z_watch",
        providerKind: "zcode",
        providerThreadId: "bb-native-z-target",
      });
      expect(activeWatches[0]!.rootPath).toBe(agentsRoot);

      // Change in another thread must NOT emit a signal
      await activeWatches[0]!.listener({
        kind: "changed",
        changes: [{ path: join(agentsRoot, "bb-native-other", "agent_1", "metadata.json"), type: "update" }],
      });
      expect(harness.experimental_getSignals()).toHaveLength(0);

      // Change in target thread MUST emit a signal
      await activeWatches[0]!.listener({
        kind: "changed",
        changes: [{ path: join(agentsRoot, "bb-native-z-target", "agent_1", "metadata.json"), type: "create" }],
      });
      expect(harness.experimental_getSignals()).toHaveLength(1);

      // Now create the agent dir and verify listHostSubagents + getHostSubagentDetail
      const agentDir = join(agentsRoot, "bb-native-z-target", "agent_1");
      mkdirSync(agentDir, { recursive: true });
      writeFileSync(
        join(agentDir, "metadata.json"),
        JSON.stringify({
          agentId: "agent_1",
          description: "ZCode Host Worker",
          status: "completed",
        }),
        "utf8",
      );
      writeFileSync(join(agentDir, "task.output"), "Task fallback output", "utf8");

      const list = await harness.experimental_call("listHostSubagents", {
        threadId: "thr_list",
        providerKind: "zcode",
        providerThreadId: "bb-native-z-target",
      });
      expect(list.summaries).toHaveLength(1);
      expect(list.summaries[0]!.id).toBe("agent_1");

      const detail = await harness.experimental_call("getHostSubagentDetail", {
        providerKind: "zcode",
        providerThreadId: "bb-native-z-target",
        subagentId: "agent_1",
      });
      expect(detail.detail).not.toBeNull();
      expect(detail.detail!.turns.at(-1)!.finalOutput).toBe("Task fallback output");
    } finally {
      await harness.experimental_dispose();
    }
  });
});
