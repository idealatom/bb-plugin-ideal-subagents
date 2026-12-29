import { describe, expect, it } from "vitest";
import type { ThreadEvent } from "../src/adapters/bb-event-items.js";
import { SubagentReducer } from "../src/adapters/bb-events.js";

function reduceThreadEvents(events: readonly ThreadEvent[]) {
  const reducer = new SubagentReducer();
  for (const event of events) reducer.apply(event);
  return {
    summaries: reducer.list(),
    details: { get: (id: string) => reducer.detail(id) },
  };
}

/** `parent` names the call an event belongs to: in its item, if it has one. */
function ev(
  seq: number,
  type: ThreadEvent["type"],
  data: { item?: object } & Record<string, unknown>,
  parent: { parentToolCallId?: string } = {},
): ThreadEvent {
  return {
    seq,
    type,
    createdAt: 1796000000000 + seq * 1000,
    data: data.item
      ? { ...data, item: { ...data.item, ...parent } }
      : { ...data, ...parent },
  } as ThreadEvent;
}

describe("bb-events adapter", () => {
  it("reduces Claude Code delegation + child webFetch + merged child backgroundTask without duplicating", () => {
    const events: ThreadEvent[] = [
      ev(1, "item/started", {
        providerThreadId: "cc-1",
        item: {
          type: "delegation",
          id: "del-1",
          childRef: "toolu_01ABC",
          label: "Fetch Claude Code auth docs",
          status: "pending",
          background: false,
          presentation: { detail: "web-fetch" },
        },
      }),
      ev(
        2,
        "item/started",
        {
          providerThreadId: "cc-1",
          item: {
            type: "backgroundTask",
            id: "bg-1",
            taskType: "local_agent",
            description: "Fetch Claude Code auth docs",
            status: "pending",
            taskStatus: "running",
          },
        },
        { parentToolCallId: "del-1" },
      ),
      ev(
        3,
        "item/started",
        {
          providerThreadId: "cc-1",
          item: {
            type: "webFetch",
            id: "wf-1",
            url: "https://code.claude.com/docs/en/authentication",
            prompt: "Check auth docs",
            status: "pending",
          },
        },
        { parentToolCallId: "del-1" },
      ),
      ev(
        4,
        "item/completed",
        {
          providerThreadId: "cc-1",
          item: {
            type: "webFetch",
            id: "wf-1",
            url: "https://code.claude.com/docs/en/authentication",
            status: "completed",
            result: "OAuth lasts 30 days",
          },
        },
        { parentToolCallId: "del-1" },
      ),
      ev(
        5,
        "item/backgroundTask/completed",
        {
          providerThreadId: "cc-1",
          item: {
            type: "backgroundTask",
            id: "bg-1",
            taskType: "local_agent",
            status: "completed",
            taskStatus: "completed",
            usage: { totalTokens: 50961, toolUses: 4, durationMs: 23715 },
            summary: "Auth tokens refresh automatically.",
          },
        },
        { parentToolCallId: "del-1" },
      ),
      ev(6, "item/completed", {
        providerThreadId: "cc-1",
        item: {
          type: "delegation",
          id: "del-1",
          childRef: "toolu_01ABC",
          label: "Fetch Claude Code auth docs",
          status: "completed",
          background: false,
          summary: "Auth tokens refresh automatically.",
        },
      }),
    ];

    const res = reduceThreadEvents(events);
    expect(res.summaries).toHaveLength(1);
    const summary = res.summaries[0]!;
    expect(summary.id).toBe("toolu_01ABC");
    expect(summary.title).toBe("Fetch Claude Code auth docs");
    expect(summary.subagentType).toBe("web-fetch");
    expect(summary.status).toBe("completed");
    expect(summary.durationMs).toBe(23715);
    expect(summary.tokens?.total).toBe(50961);
    expect(summary.toolCallCount).toBe(1);

    const detail = res.details.get(summary.id);
    expect(detail).toBeDefined();
    expect(detail!.turns.at(-1)!.finalOutput).toContain("Auth tokens refresh automatically.");
    expect(detail!.steps.flatMap((s) => s.toolCalls)).toHaveLength(1);
    expect(detail!.steps.flatMap((s) => s.toolCalls)[0]!.name).toBe("webFetch");
  });

  it("excludes local_bash background tasks while allowing top-level agent/workflow background tasks", () => {
    const events: ThreadEvent[] = [
      ev(1, "item/started", {
        item: {
          type: "backgroundTask",
          id: "bash-1",
          taskType: "local_bash",
          description: "npm test",
          status: "pending",
          taskStatus: "running",
        },
      }),
      ev(2, "item/started", {
        item: {
          type: "backgroundTask",
          id: "wf-task-1",
          taskType: "workflow",
          description: "Parallel Audit Workflow",
          status: "pending",
          taskStatus: "running",
        },
      }),
    ];

    const res = reduceThreadEvents(events);
    expect(res.summaries).toHaveLength(1);
    expect(res.summaries[0]!.id).toBe("wf-task-1");
    expect(res.summaries[0]!.kind).toBe("workflow");
    expect(res.summaries[0]!.status).toBe("running");
  });

  it("groups multi-turn Codex delegations sharing persistent childRef into one logical agent with turnIndex", () => {
    const events: ThreadEvent[] = [
      ev(1, "item/started", {
        item: {
          type: "delegation",
          id: "inv-1",
          childRef: "codex-thread-abc",
          label: "/workspace/reviewer",
          status: "pending",
        },
      }),
      ev(
        2,
        "item/completed",
        {
          item: {
            type: "reasoning",
            id: "r-1",
            summary: ["Inspecting src/renderer.ts"],
            content: [],
          },
        },
        { parentToolCallId: "inv-1" },
      ),
      ev(
        3,
        "item/agentMessage/delta",
        { itemId: "m-1", delta: "Found 2 issues." },
        { parentToolCallId: "inv-1" },
      ),
      ev(4, "item/completed", {
        item: {
          type: "delegation",
          id: "inv-1",
          childRef: "codex-thread-abc",
          label: "/workspace/reviewer",
          status: "completed",
        },
      }),
      ev(10, "item/started", {
        item: {
          type: "delegation",
          id: "inv-2",
          childRef: "codex-thread-abc",
          label: "/workspace/reviewer",
          status: "pending",
        },
      }),
      ev(
        11,
        "item/completed",
        {
          item: {
            type: "commandExecution",
            id: "cmd-2",
            command: "sed -n '1,20p' src/engine.ts",
            status: "completed",
            aggregatedOutput: "export function render() {}",
          },
        },
        { parentToolCallId: "inv-2" },
      ),
      ev(
        12,
        "item/agentMessage/delta",
        { itemId: "m-2", delta: "Second check clean." },
        { parentToolCallId: "inv-2" },
      ),
      ev(13, "item/completed", {
        item: {
          type: "delegation",
          id: "inv-2",
          childRef: "codex-thread-abc",
          label: "/workspace/reviewer",
          status: "completed",
        },
      }),
    ];

    const res = reduceThreadEvents(events);
    expect(res.summaries).toHaveLength(1);
    expect(res.summaries[0]!.id).toBe("codex-thread-abc");
    const detail = res.details.get("codex-thread-abc")!;
    expect(detail.steps.some((s) => s.turnIndex === 1)).toBe(true);
    expect(detail.steps.some((s) => s.turnIndex === 2)).toBe(true);
    expect(detail.steps.some((s) => s.thinking?.includes("Inspecting src/renderer.ts"))).toBe(true);
    expect(detail.turns.at(-1)!.finalOutput).toContain("Second check clean.");
  });

  it("attaches nested depth-2 delegations to parent children instead of top-level summaries", () => {
    const events: ThreadEvent[] = [
      ev(1, "item/started", {
        item: {
          type: "delegation",
          id: "top-1",
          childRef: "ref-top",
          label: "Lead Reviewer",
          status: "pending",
        },
      }),
      ev(
        2,
        "item/started",
        {
          item: {
            type: "delegation",
            id: "nested-1",
            childRef: "ref-nested",
            label: "Security Helper",
            status: "pending",
          },
        },
        { parentToolCallId: "top-1" },
      ),
      ev(
        3,
        "item/completed",
        {
          item: {
            type: "delegation",
            id: "nested-1",
            childRef: "ref-nested",
            label: "Security Helper",
            status: "completed",
            summary: "No vulns",
          },
        },
        { parentToolCallId: "top-1" },
      ),
      ev(4, "item/completed", {
        item: {
          type: "delegation",
          id: "top-1",
          childRef: "ref-top",
          label: "Lead Reviewer",
          status: "completed",
        },
      }),
    ];

    const res = reduceThreadEvents(events);
    expect(res.summaries).toHaveLength(1);
    expect(res.summaries[0]!.id).toBe("ref-top");
    expect(res.summaries[0]!.childCount).toBe(1);
    expect(res.summaries[0]!.runningChildCount).toBe(0);

    const topDetail = res.details.get("ref-top")!;
    expect(topDetail.children).toHaveLength(1);
    expect(topDetail.children[0]!.id).toBe("ref-nested");
    expect(topDetail.children[0]!.parentId).toBe("ref-top");

    const nestedDetail = res.details.get("ref-nested")!;
    expect(nestedDetail.summary.parentId).toBe("ref-top");
    expect(nestedDetail.turns.at(-1)!.finalOutput).toBe("No vulns");
  });

  it("parses real SDK workflow.agents shape (index/state/resultPreview), maps interrupted/killed statuses, and avoids double-counting cumulative usage", () => {
    const events: ThreadEvent[] = [
      ev(1, "item/started", {
        item: {
          type: "backgroundTask",
          id: "wf-sdk-1",
          taskType: "workflow",
          description: "SDK Workflow",
          status: "pending",
          taskStatus: "running",
          usage: { totalTokens: 1000, toolUses: 2, durationMs: 5000 },
          workflow: {
            agents: [
              {
                index: 0,
                label: "Batch 0",
                model: "claude-sonnet",
                state: "done",
                agentType: "research",
                resultPreview: "Batch 0 OK",
                tokens: 600,
                toolCalls: 3,
                durationMs: 2500,
              },
              {
                index: 1,
                label: "Batch 1",
                model: "claude-sonnet",
                state: "queued",
                agentType: "research",
              },
            ],
          },
        },
      }),
      ev(2, "item/backgroundTask/completed", {
        item: {
          type: "backgroundTask",
          id: "wf-sdk-1",
          taskType: "workflow",
          description: "SDK Workflow",
          status: "completed",
          taskStatus: "killed",
          usage: { totalTokens: 1500, toolUses: 3, durationMs: 8000 },
        },
      }),
      ev(3, "item/started", {
        item: {
          type: "delegation",
          id: "del-ws",
          childRef: "ref-ws",
          label: "Search agent",
          status: "pending",
        },
      }),
      ev(
        4,
        "item/completed",
        {
          item: {
            type: "webSearch",
            id: "ws-1",
            queries: ["bb plugin sdk", "node sqlite"],
            status: "completed",
            resultText: "Found 5 docs",
          },
        },
        { parentToolCallId: "del-ws" },
      ),
      ev(
        5,
        "item/reasoning/summaryTextDelta",
        { itemId: "r-stream", delta: "Thinking stream..." },
        { parentToolCallId: "del-ws" },
      ),
      ev(
        6,
        "item/completed",
        {
          item: {
            type: "reasoning",
            id: "r-stream",
            summary: [],
            content: [],
          },
        },
        { parentToolCallId: "del-ws" },
      ),
      ev(7, "item/completed", {
        item: {
          type: "delegation",
          id: "del-ws",
          childRef: "ref-ws",
          label: "Search agent",
          status: "interrupted",
        },
      }),
    ];

    const res = reduceThreadEvents(events);
    const wf = res.summaries.find((s) => s.id === "wf-sdk-1")!;
    expect(wf.status).toBe("failed");
    expect(wf.durationMs).toBe(8000);
    expect(wf.tokens?.total).toBe(1500);
    expect(wf.childCount).toBe(2);
    expect(wf.runningChildCount).toBe(1);

    const wfDetail = res.details.get("wf-sdk-1")!;
    expect(wfDetail.children.map((c) => c.title).sort()).toEqual(["Batch 0", "Batch 1"]);
    const batch0 = res.details.get("wf-sdk-1:agent:0")!;
    expect(batch0.summary.status).toBe("completed");
    expect(batch0.summary.toolCallCount).toBe(3);
    expect(batch0.summary.tokens?.total).toBe(600);
    expect(batch0.turns.at(-1)!.finalOutput).toBe("Batch 0 OK");

    const wsSummary = res.summaries.find((s) => s.id === "ref-ws")!;
    expect(wsSummary.status).toBe("failed");
    const wsDetail = res.details.get("ref-ws")!;
    const wsTool = wsDetail.steps.flatMap((s) => s.toolCalls)[0]!;
    expect(wsTool.summary).toContain("bb plugin sdk");
    expect(wsTool.outputPreview).toBe("Found 5 docs");
    const reasonStep = wsDetail.steps.find((s) => s.thinking === "Thinking stream...")!;
    expect(reasonStep.status).toBe("completed");
  });

  it("clears finishedAt when a multi-turn delegation resumes into running", () => {
    const events: ThreadEvent[] = [
      ev(1, "item/started", {
        item: { type: "delegation", id: "t1", childRef: "persist-1", label: "Reviewer", status: "pending" },
      }),
      ev(2, "item/completed", {
        item: { type: "delegation", id: "t1", childRef: "persist-1", label: "Reviewer", status: "completed" },
      }),
      ev(10, "item/started", {
        item: { type: "delegation", id: "t2", childRef: "persist-1", label: "Reviewer", status: "pending" },
      }),
    ];
    const res = reduceThreadEvents(events);
    expect(res.summaries[0]!.status).toBe("running");
    expect(res.summaries[0]!.finishedAt).toBeNull();
  });

  it("uses SubagentHandback arguments.message as finalOutput and prevents delegation/backgroundTask stubs from overwriting it", () => {
    const report = "## Audit Report\n\nAll 3 endpoints passed validation.";
    const events: ThreadEvent[] = [
      ev(1, "item/started", {
        item: {
          type: "delegation",
          id: "del-hb",
          childRef: "ref-hb",
          label: "Code Auditor",
          status: "pending",
        },
      }),
      ev(
        2,
        "item/started",
        {
          item: {
            type: "toolCall",
            id: "tc-hb",
            tool: "SubagentHandback",
            status: "running",
            arguments: { message: report },
          },
        },
        { parentToolCallId: "del-hb" },
      ),
      ev(
        3,
        "item/completed",
        {
          item: {
            type: "toolCall",
            id: "tc-hb",
            tool: "SubagentHandback",
            status: "completed",
            arguments: { message: report },
            output: JSON.stringify({
              success: true,
              message: "Report delivered to your caller.",
            }),
          },
        },
        { parentToolCallId: "del-hb" },
      ),
      ev(
        4,
        "item/backgroundTask/completed",
        {
          item: {
            type: "backgroundTask",
            id: "bg-hb",
            taskType: "local_agent",
            status: "completed",
            summary:
              'This agent\'s report was delivered to you as a message from "ref-hb" (its SubagentHandback call). Read it there; it is not repeated here.',
          },
        },
        { parentToolCallId: "del-hb" },
      ),
      ev(5, "item/completed", {
        item: {
          type: "delegation",
          id: "del-hb",
          childRef: "ref-hb",
          label: "Code Auditor",
          status: "completed",
          summary:
            'This agent\'s report was delivered to you as a message from "ref-hb" (its SubagentHandback call). Read it there; it is not repeated here.',
        },
      }),
    ];

    const res = reduceThreadEvents(events);
    const detail = res.details.get("ref-hb")!;
    expect(detail.turns.at(-1)!.finalOutput).toBe(report);
  });

  it("ignores empty SubagentHandback message and keeps normal delegation summary", () => {
    const events: ThreadEvent[] = [
      ev(1, "item/started", {
        item: {
          type: "delegation",
          id: "del-empty-hb",
          childRef: "ref-empty-hb",
          label: "Worker",
          status: "pending",
        },
      }),
      ev(
        2,
        "item/completed",
        {
          item: {
            type: "toolCall",
            id: "tc-empty-hb",
            tool: "SubagentHandback",
            status: "completed",
            arguments: { message: "   " },
          },
        },
        { parentToolCallId: "del-empty-hb" },
      ),
      ev(3, "item/completed", {
        item: {
          type: "delegation",
          id: "del-empty-hb",
          childRef: "ref-empty-hb",
          label: "Worker",
          status: "completed",
          summary: "Normal fallback summary",
        },
      }),
    ];

    const res = reduceThreadEvents(events);
    expect(res.details.get("ref-empty-hb")!.turns.at(-1)!.finalOutput).toBe(
      "Normal fallback summary",
    );
  });

  it("preserves SubagentHandback report on top-level backgroundTask and allows newer SubagentHandback to update it", () => {
    const events: ThreadEvent[] = [
      ev(1, "item/started", {
        item: {
          type: "backgroundTask",
          id: "bg-top-hb",
          taskType: "local_agent",
          description: "Background Reviewer",
          status: "running",
        },
      }),
      ev(
        2,
        "item/completed",
        {
          item: {
            type: "toolCall",
            id: "tc-hb-1",
            tool: "SubagentHandback",
            status: "completed",
            arguments: { message: "Draft report v1" },
          },
        },
        { parentToolCallId: "bg-top-hb" },
      ),
      ev(
        3,
        "item/completed",
        {
          item: {
            type: "toolCall",
            id: "tc-hb-2",
            tool: "SubagentHandback",
            status: "completed",
            arguments: { message: "Final report v2" },
          },
        },
        { parentToolCallId: "bg-top-hb" },
      ),
      ev(4, "item/backgroundTask/completed", {
        item: {
          type: "backgroundTask",
          id: "bg-top-hb",
          taskType: "local_agent",
          description: "Background Reviewer",
          status: "completed",
          summary: "Harness stub summary",
        },
      }),
    ];

    const res = reduceThreadEvents(events);
    expect(res.details.get("bg-top-hb")!.turns.at(-1)!.finalOutput).toBe("Final report v2");
  });

  it("keeps SubagentHandback report over subsequent agentMessage/delta in the same turn, resets on next turn, and ignores failed handback", () => {
    const events: ThreadEvent[] = [
      // Turn 1: SubagentHandback succeeds, then agent emits a closing agentMessage + delta
      ev(1, "item/started", {
        item: {
          type: "delegation",
          id: "del-t1",
          childRef: "ref-mt",
          label: "Multi-turn Agent",
          status: "pending",
        },
      }),
      ev(
        2,
        "item/started",
        {
          item: {
            type: "toolCall",
            id: "tc-hb-t1",
            tool: "SubagentHandback",
            status: "running",
            arguments: { message: "Turn 1 full report" },
          },
        },
        { parentToolCallId: "del-t1" },
      ),
      ev(
        3,
        "item/completed",
        {
          item: {
            type: "toolCall",
            id: "tc-hb-t1",
            tool: "SubagentHandback",
            status: "completed",
            output: '{"success":true}',
          },
        },
        { parentToolCallId: "del-t1" },
      ),
      ev(
        4,
        "item/agentMessage/delta",
        { itemId: "msg-t1", delta: "Done." },
        { parentToolCallId: "del-t1" },
      ),
      ev(
        5,
        "item/completed",
        {
          item: {
            type: "agentMessage",
            id: "msg-t1",
            text: "Done. Report delivered.",
          },
        },
        { parentToolCallId: "del-t1" },
      ),
      ev(6, "item/completed", {
        item: {
          type: "delegation",
          id: "del-t1",
          childRef: "ref-mt",
          label: "Multi-turn Agent",
          status: "completed",
          summary: "Stub summary for turn 1",
        },
      }),
    ];

    const afterTurn1 = reduceThreadEvents(events);
    const detailT1 = afterTurn1.details.get("ref-mt")!;
    expect(detailT1.turns.at(-1)!.finalOutput).toBe("Turn 1 full report");
    expect(detailT1.steps.some((s) => s.text === "Done. Report delivered.")).toBe(
      true,
    );
    const hbTool = detailT1.steps
      .flatMap((s) => s.toolCalls)
      .find((tc) => tc.name === "SubagentHandback")!;
    expect(hbTool.summary).toBe("Turn 1 full report");

    // Turn 2: failed SubagentHandback must not overwrite finalOutput or block Turn 2 summary
    const turn2Events: ThreadEvent[] = [
      ...events,
      ev(7, "item/started", {
        item: {
          type: "delegation",
          id: "del-t2",
          childRef: "ref-mt",
          label: "Multi-turn Agent",
          status: "pending",
        },
      }),
      ev(
        8,
        "item/completed",
        {
          item: {
            type: "toolCall",
            id: "tc-hb-fail",
            tool: "SubagentHandback",
            status: "failed",
            arguments: { message: "Should not be used" },
          },
        },
        { parentToolCallId: "del-t2" },
      ),
      ev(9, "item/completed", {
        item: {
          type: "delegation",
          id: "del-t2",
          childRef: "ref-mt",
          label: "Multi-turn Agent",
          status: "completed",
          summary: "Turn 2 real summary",
        },
      }),
    ];

    const afterTurn2 = reduceThreadEvents(turn2Events);
    expect(afterTurn2.details.get("ref-mt")!.turns.at(-1)!.finalOutput).toBe(
      "Turn 2 real summary",
    );
  });

  const childItem = (
    seq: number,
    type: ThreadEvent["type"],
    parentToolCallId: string | null,
    item: object,
  ) => ev(seq, type, { item }, parentToolCallId ? { parentToolCallId } : {});
  const agentTask = (id: string, taskStatus: string, extra = {}) => ({
    type: "backgroundTask",
    id,
    familyId: "family-1",
    taskType: "local_agent",
    description: "Port adapters",
    status: taskStatus === "running" ? "pending" : taskStatus,
    taskStatus,
    ...extra,
  });
  const launch = [
    childItem(1, "item/started", null, {
      type: "delegation",
      id: "del-1",
      childRef: "agent-1",
      label: "Port adapters",
      status: "pending",
    }),
    childItem(2, "item/started", "del-1", agentTask("task-1", "running")),
    childItem(3, "item/completed", null, {
      type: "delegation",
      id: "del-1",
      childRef: "agent-1",
      label: "Port adapters",
      status: "completed",
      summary: "Async agent launched successfully.",
    }),
  ];

  it("keeps a background agent running until its own task finishes", () => {
    const live = reduceThreadEvents(launch);
    expect(live.summaries).toHaveLength(1);
    expect(live.summaries[0]).toMatchObject({ status: "running", finishedAt: null });
    expect(live.details.get("agent-1")!.turns.at(-1)!.finalOutput).toBeNull();

    for (const outcome of ["completed", "failed"] as const) {
      const done = reduceThreadEvents([
        ...launch,
        childItem(60, "item/backgroundTask/completed", "del-1", agentTask("task-1", outcome)),
      ]);
      expect(done.summaries[0]!.status).toBe(outcome);
      expect(done.summaries[0]!.finishedAt).toBe(
        new Date(1_796_000_060_000).toISOString(),
      );
    }
  });

  it("shows a resumed agent as the same agent running another turn", () => {
    const resumed = [
      ...launch,
      childItem(60, "item/backgroundTask/completed", "del-1", agentTask("task-1", "completed")),
      childItem(70, "item/started", "send-1", agentTask("task-2", "running")),
      childItem(71, "item/completed", "send-1", {
        type: "commandExecution",
        id: "cmd-1",
        command: "bun test",
        status: "completed",
        exitCode: 0,
      }),
    ];
    const live = reduceThreadEvents(resumed);
    expect(live.summaries).toHaveLength(1);
    expect(live.summaries[0]).toMatchObject({
      status: "running",
      startedAt: new Date(1_796_000_070_000).toISOString(),
    });
    expect(live.details.get("agent-1")!.steps.at(-1)).toMatchObject({
      turnIndex: 2,
      toolCalls: [{ summary: "bun test", exitCode: 0 }],
    });

    const done = reduceThreadEvents([
      ...resumed,
      childItem(80, "item/backgroundTask/completed", "send-1", agentTask("task-2", "completed")),
    ]);
    expect(done.summaries[0]!.status).toBe("completed");
  });

  it("keeps what each turn was told, how long it took and what it reported", () => {
    const reducer = new SubagentReducer();
    // Always under the launch, whichever message the agent works on.
    const handback = (seq: number, message: string) =>
      childItem(seq, "item/completed", "del-1", {
        type: "toolCall",
        id: `handback-${seq}`,
        tool: "SubagentHandback",
        status: "completed",
        arguments: { message },
      });
    const usage = (durationMs: number, totalTokens: number) => ({
      usage: { durationMs, totalTokens, toolUses: 1 },
      summary: "This agent's report was delivered to you as a message.",
    });
    const turns = () => reducer.detail("agent-1")!.turns;
    reducer.apply(ev(0, "thread/identity", { providerThreadId: "session-1" }));
    for (const event of [
      ...launch,
      handback(50, "Round 1: two findings"),
      childItem(60, "item/backgroundTask/completed", "del-1", agentTask("task-1", "completed", usage(57_000, 100))),
    ]) {
      reducer.apply(event);
    }

    // bb does not say what the launch told the agent, its transcript does.
    expect(reducer.transcriptToRead("agent-1")).toEqual({
      sessionId: "session-1",
      agentId: "family-1",
    });
    reducer.addPrompt("agent-1", "Review the diff");
    expect(reducer.transcriptToRead("agent-1")).toBeNull();

    for (const event of [
      childItem(70, "item/started", null, {
        type: "toolCall",
        id: "send-1",
        tool: "SendMessage",
        status: "pending",
        arguments: { to: "family-1", summary: "Round 2", message: "Both are fixed" },
      }),
      childItem(71, "item/started", "send-1", agentTask("task-2", "running")),
    ]) {
      reducer.apply(event);
    }
    expect(turns()).toEqual([
      {
        index: 1,
        prompt: "Review the diff",
        startedAt: new Date(1_796_000_001_000).toISOString(),
        durationMs: 57_000,
        finalOutput: "Round 1: two findings",
      },
      {
        index: 2,
        prompt: "Both are fixed",
        startedAt: new Date(1_796_000_071_000).toISOString(),
        durationMs: null,
        finalOutput: null,
      },
    ]);

    reducer.apply(handback(80, "Round 2: OK"));
    reducer.apply(
      childItem(90, "item/backgroundTask/completed", "send-1", agentTask("task-2", "completed", usage(18_000, 30))),
    );
    expect(turns().map(({ durationMs, finalOutput }) => [durationMs, finalOutput])).toEqual([
      [57_000, "Round 1: two findings"],
      [18_000, "Round 2: OK"],
    ]);
    const { summary, steps } = reducer.detail("agent-1")!;
    expect(steps.map(({ turnIndex }) => turnIndex)).toEqual([1, 2]);
    expect(summary).toMatchObject({
      status: "completed",
      durationMs: 75_000,
      tokens: { total: 130 },
    });
  });

  it("does not fail an agent because of its background shell command", () => {
    const { summaries } = reduceThreadEvents([
      ...launch,
      childItem(10, "item/backgroundTask/completed", "del-1", {
        ...agentTask("bash-1", "failed"),
        taskType: "local_bash",
      }),
    ]);
    expect(summaries[0]!.status).toBe("running");
  });

  const command = (seq: number, id: string, output?: string) =>
    childItem(seq, output ? "item/completed" : "item/started", "del-1", {
      type: "commandExecution",
      id,
      command: `run ${id}`,
      status: output ? "completed" : "pending",
      aggregatedOutput: output,
    });

  it("ignores the thread's own activity and reads on after it was asked", () => {
    const reducer = new SubagentReducer();
    reducer.apply(
      childItem(1, "item/completed", null, {
        type: "commandExecution",
        id: "own",
        command: "ls",
        status: "completed",
      }),
    );
    expect(reducer.list()).toEqual([]);
    for (const event of launch) reducer.apply(event);
    expect(reducer.list()).toEqual(reduceThreadEvents(launch).summaries);
  });

  it("gives out details that later events leave as they were", () => {
    const reducer = new SubagentReducer();
    for (const event of [...launch, command(4, "cmd-1")]) reducer.apply(event);
    const before = reducer.detail("agent-1")!;
    reducer.apply(command(5, "cmd-1", "done"));
    expect(before.steps[0]).toMatchObject({
      status: "running",
      toolCalls: [{ status: "running", outputPreview: null }],
    });
    expect(reducer.detail("agent-1")!.steps[0]!.status).toBe("completed");
  });

  it("ends the agents an interrupted turn stopped, and none that run in the background", () => {
    const delegation = (seq: number, id: string, childRef: string, parent = {}) =>
      ev(seq, "item/started", {
        item: { type: "delegation", id, childRef, label: childRef, status: "pending" },
      }, parent);
    const task = (seq: number, id: string, taskType: string, extra: object, parent = {}) =>
      ev(seq, "item/started", {
        item: { type: "backgroundTask", id, taskType, description: id, status: "pending", taskStatus: "running", ...extra },
      }, parent);
    const reducer = new SubagentReducer();
    const statuses = (...ids: string[]) =>
      ids.map((id) => reducer.detail(id)!.summary.status);
    const events = [
      delegation(1, "call-plain", "plain"),
      delegation(2, "call-under", "under-plain", { parentToolCallId: "call-plain" }),
      ev(3, "item/started", {
        item: { type: "commandExecution", id: "cmd", command: "npm test", status: "pending" },
      }, { parentToolCallId: "call-plain" }),
      delegation(4, "call-back", "back"),
      task(5, "task-back", "local_agent", {}, { parentToolCallId: "call-back" }),
      delegation(6, "call-below", "under-back", { parentToolCallId: "call-back" }),
      task(7, "flow", "local_workflow", {
        workflow: { agents: [{ index: 0, label: "Worker", state: "running" }] },
      }),
    ];
    for (const event of events) reducer.apply(event);
    const stopped = ["plain", "under-plain"];
    const background = ["back", "under-back", "flow", "flow:agent:0"];

    reducer.apply(ev(8, "turn/completed", { status: "completed" }));
    expect(statuses(...stopped, ...background)).toEqual(Array(6).fill("running"));

    const end = ev(9, "turn/completed", { status: "interrupted" });
    reducer.apply(end);
    expect(statuses(...stopped)).toEqual(["failed", "failed"]);
    expect(statuses(...background)).toEqual(Array(4).fill("running"));
    expect(reducer.detail("plain")).toMatchObject({
      summary: { finishedAt: new Date(end.createdAt).toISOString() },
      steps: [{ status: "failed", toolCalls: [{ status: "failed" }] }],
    });

    reducer.apply(delegation(10, "call-again", "plain"));
    expect(statuses("plain")).toEqual(["running"]);
  });

  it("follows an agent whose items end under a call that bb never shows", () => {
    const reducer = new SubagentReducer();
    const command = (seq: number, id: string, call: string, status: string) =>
      ev(seq, status === "pending" ? "item/started" : "item/completed", {
        item: { type: "commandExecution", id, command: id, status },
      }, { parentToolCallId: call });
    const delegation = (seq: number, status: string) =>
      ev(seq, status === "pending" ? "item/started" : "item/completed", {
        item: { type: "delegation", id: "call-1", childRef: "codex-1", label: "Review", status },
      });
    for (const event of [
      delegation(1, "pending"),
      command(2, "first", "call-1", "pending"),
      command(3, "never-ends", "call-1", "pending"),
      command(4, "elsewhere", "call-unknown", "completed"),
      // bb gave the call another id, and only its items tell.
      command(5, "first", "call-2", "failed"),
      ev(6, "item/completed", {
        item: { type: "agentMessage", id: "msg", text: "All reviewed." },
      }, { parentToolCallId: "call-2" }),
      delegation(7, "completed"),
    ]) {
      reducer.apply(event);
    }
    expect(reducer.detail("codex-1")).toMatchObject({
      summary: { status: "completed", stepCount: 3, toolCallCount: 2 },
      turns: [{ index: 1, finalOutput: "All reviewed." }],
      steps: [
        { turnIndex: 1, status: "failed", toolCalls: [{ id: "first", status: "failed" }] },
        { turnIndex: 1, status: "completed", toolCalls: [{ id: "never-ends", status: "completed" }] },
        { turnIndex: 1, text: "All reviewed." },
      ],
    });
  });

  it("keeps the latest steps of a long run and counts them all", () => {
    const reducer = new SubagentReducer();
    for (const event of launch) reducer.apply(event);
    for (let n = 1; n <= 250; n++) reducer.apply(command(n + 10, `cmd-${n}`, "ok"));
    const { steps, summary } = reducer.detail("agent-1")!;
    expect(summary).toMatchObject({ stepCount: 250, toolCallCount: 250 });
    expect([steps.length, steps[0]!.index, steps.at(-1)!.index]).toEqual([200, 51, 250]);
  });

  it("counts a command once though many others began before it ended", () => {
    const reducer = new SubagentReducer();
    for (const event of launch) reducer.apply(event);
    reducer.apply(command(5, "long"));
    for (let n = 1; n <= 250; n++) reducer.apply(command(n + 10, `cmd-${n}`, "ok"));
    reducer.apply(command(300, "long", "done"));
    const { steps, summary } = reducer.detail("agent-1")!;
    expect(summary).toMatchObject({ stepCount: 251, toolCallCount: 251 });
    expect(steps).toHaveLength(200);
    expect(steps[0]).toMatchObject({
      index: 1,
      toolCalls: [{ id: "long", status: "completed", durationMs: 295_000 }],
    });
  });

  it("comes back to its limit once commands that ran side by side end", () => {
    const reducer = new SubagentReducer();
    for (const event of launch) reducer.apply(event);
    for (let n = 1; n <= 210; n++) reducer.apply(command(n + 10, `cmd-${n}`));
    for (let n = 1; n <= 210; n++) reducer.apply(command(n + 300, `cmd-${n}`, "ok"));
    const { steps, summary } = reducer.detail("agent-1")!;
    expect(summary).toMatchObject({ stepCount: 210, toolCallCount: 210 });
    expect(steps).toHaveLength(200);
  });

  it("finds an agent by any call that launched or resumed it, however deep", () => {
    const reducer = new SubagentReducer();
    for (const event of launch) reducer.apply(event);
    reducer.apply(childItem(5, "item/started", "send-1", agentTask("task-2", "running")));
    reducer.apply(
      childItem(6, "item/started", "del-1", {
        type: "delegation",
        id: "del-nested",
        childRef: "agent-nested",
        label: "Nested",
        status: "pending",
      }),
    );
    expect(
      ["del-1", "send-1", "agent-1", "del-nested", "unknown"].map((id) =>
        reducer.agentIdOf(id),
      ),
    ).toEqual(["agent-1", "agent-1", "agent-1", "agent-nested", "unknown"]);
    expect(reducer.detail(reducer.agentIdOf("del-nested"))!.summary.parentId).toBe("agent-1");
  });
});
