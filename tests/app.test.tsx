// @vitest-environment jsdom
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type {
  SubagentDetailResult,
  SubagentsListResult,
} from "../src/types.js";
import {
  AgentMessage,
  useSelectionActions,
} from "../src/components/AgentMessage.js";
import { Duration } from "../src/components/Duration.js";
import { formatDuration } from "../src/components/format.js";
import { makePromptFilename } from "../src/components/TaskPromptViewer.js";

afterEach(() => {
  cleanup();
});

function sampleListResult(): SubagentsListResult {
  return {
    threadId: "thr_1",
    providerId: "agy",
    truncated: false,
    hostWarning: null,
    subagents: [
      {
        id: "wf-1",
        parentId: null,
        source: "agy",
        kind: "workflow",
        title: "Analyze project modules",
        subagentType: "workflow",
        model: null,
        status: "running",
        startedAt: "2026-12-02T10:00:00.000Z",
        finishedAt: null,
        durationMs: null,
        stepCount: 4,
        toolCallCount: 0,
        childCount: 2,
        runningChildCount: 1,
        latestActivity: "Wave 2/6 running",
        tokens: null,
      },
      {
        id: "sub-1",
        parentId: null,
        source: "agy",
        kind: "subagent",
        title: "Code Reviewer",
        subagentType: "research",
        model: "gemini-4-hydrogen-tiered-xhigh",
        status: "completed",
        startedAt: "2026-12-02T09:50:00.000Z",
        finishedAt: "2026-12-02T09:51:12.000Z",
        durationMs: 72_000,
        stepCount: 6,
        toolCallCount: 4,
        childCount: 0,
        runningChildCount: 0,
        latestActivity: "Completed",
        tokens: { input: 12000, output: 1400, cacheRead: 4000 },
      },
    ],
  };
}

function sampleWorkflowDetail(): SubagentDetailResult {
  const wf = sampleListResult().subagents[0]!;
  return {
    threadId: "thr_1",
    hostWarning: null,
    detail: {
      summary: wf,
      prompt: "Workflow script: /tmp/analyze.py",
      finalOutput: null,
      truncated: false,
      steps: [
        {
          index: 1,
          turnIndex: 1,
          timestamp: "2026-12-02T10:00:05.000Z",
          status: "completed",
          model: null,
          thinking: null,
          text: "[phase] Static Module Analysis",
          toolCalls: [],
        },
      ],
      children: [
        {
          id: "worker-1",
          parentId: "wf-1",
          source: "agy",
          kind: "subagent",
          title: "Analyze batch 001",
          subagentType: "research",
          model: "gemini-4-hydrogen-tiered-high",
          status: "completed",
          startedAt: "2026-12-02T10:00:02.000Z",
          finishedAt: "2026-12-02T10:00:30.000Z",
          durationMs: 28_000,
          stepCount: 2,
          toolCallCount: 1,
          childCount: 0,
          runningChildCount: 0,
          latestActivity: "Completed",
          tokens: { input: 3000, output: 400, cacheRead: 0 },
        },
      ],
    },
  };
}

function sampleWorkerDetail(): SubagentDetailResult {
  const worker = sampleWorkflowDetail().detail!.children[0]!;
  return {
    threadId: "thr_1",
    hostWarning: null,
    detail: {
      summary: worker,
      prompt: "Analyze 120 project modules",
      finalOutput: "All 120 modules analyzed cleanly.",
      truncated: false,
      children: [],
      steps: [
        {
          index: 1,
          turnIndex: 1,
          timestamp: "2026-12-02T10:00:04.000Z",
          status: "completed",
          model: "gemini-4-hydrogen-tiered-high",
          thinking: "Checking module dependencies and export boundaries carefully.",
          text: null,
          toolCalls: [
            {
              id: "tc-w1",
              name: "read_file",
              summary: "batch_001.json",
              status: "completed",
              durationMs: 40,
              outputPreview: "[{\"id\":1}]",
            },
          ],
        },
      ],
    },
  };
}

describe("app.tsx frontend slots", () => {
  it("registers Info section, Context Card section, and Subagents fixed thread tab", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    expect(app.threadInfoSections.some((s) => s.id === "subagents")).toBe(true);
    expect(app.threadContextCardSections.some((s) => s.id === "subagents")).toBe(true);
    const tab = app.tabs.find((t) => t.id === "subagents");
    expect(tab).toBeDefined();
    expect(tab!.availability).toBe("fixed");
    expect(tab!.context).toEqual({ kind: "thread" });
  });

  it("hides Info section when thread has 0 subagents and opens tab with target on click", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const infoSlot = app.threadInfoSections.find((s) => s.id === "subagents")!;

    const empty = renderSlot(
      infoSlot,
      { threadId: "thr_empty", projectId: "proj_1", environment: null },
      {
        rpc: {
          listSubagents: () => ({
            threadId: "thr_empty",
            providerId: "agy",
            subagents: [],
            truncated: false,
            hostWarning: null,
          }),
        },
      },
    );
    await waitFor(() => {
      expect(empty.inspection.rpcCalls.some((c) => c.method === "listSubagents")).toBe(true);
    });
    expect(empty.container.textContent).toBe("");
    empty.lifecycle.unmount();

    const openTab = vi.fn(() => true);
    const filled = renderSlot(
      infoSlot,
      { threadId: "thr_1", projectId: "proj_1", environment: { id: "env_1" } },
      {
        rpc: {
          listSubagents: () => sampleListResult(),
        },
        experimental_panel: { openTab },
      },
    );

    const reviewerRow = await filled.findByText("Code Reviewer");
    fireEvent.click(reviewerRow);
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        tab: { id: "subagents", context: { kind: "thread" }, availability: "fixed" },
        target: { subagentId: "sub-1" },
      }),
    );
    filled.lifecycle.unmount();
  });

  it("respects showInThreadContextCard setting in Context Card section", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const cardSlot = app.threadContextCardSections.find((s) => s.id === "subagents")!;

    const hidden = renderSlot(
      cardSlot,
      { threadId: "thr_1", projectId: "proj_1", environment: null },
      {
        settings: { showInThreadContextCard: false },
        rpc: { listSubagents: () => sampleListResult() },
      },
    );
    expect(hidden.container.textContent).toBe("");
    hidden.lifecycle.unmount();

    const shown = renderSlot(
      cardSlot,
      { threadId: "thr_1", projectId: "proj_1", environment: null },
      {
        settings: { showInThreadContextCard: true },
        rpc: { listSubagents: () => sampleListResult() },
      },
    );
    expect(await shown.findByText(/Analyze project modules/)).toBeTruthy();
    shown.lifecycle.unmount();
  });

  it("lists four agents in the Context Card before its \"more\" toggle", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const base = sampleListResult().subagents[1]!;
    const card = renderSlot(
      app.threadContextCardSections.find((s) => s.id === "subagents")!,
      { threadId: "thr_1", projectId: "proj_1", environment: null },
      {
        rpc: {
          listSubagents: () => ({
            ...sampleListResult(),
            subagents: [1, 2, 3, 4, 5, 6].map((n) => ({
              ...base,
              id: `sub-${n}`,
              title: `Agent ${n}`,
            })),
          }),
        },
      },
    );
    // bb's own list draws the "N more" toggle; the test host only records the limit.
    await card.findByText(/Agent 6/);
    expect(card.container.querySelector("ul")?.dataset.limit).toBe("4");
    card.lifecycle.unmount();
  });

  it("opens a subagent clicked in the thread in its tab, and leaves other rows and threads alone", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const openTab = vi.fn(() => true);
    const expandInPlace = vi.fn();
    const rows = render(
      <>
        {[
          "thr_1:delegation:call-1",
          "thr_1:command:call-2",
          "thr_2:delegation:call-3",
        ].map((id) => (
          <div key={id} data-timeline-row-id={id}>
            <button type="button" aria-expanded={false} onClick={expandInPlace}>
              <span>{id}</span>
            </button>
          </div>
        ))}
      </>,
    );
    const slot = renderSlot(
      app.threadHeaderRows.find((s) => s.id === "visible-thread")!,
      { threadId: "thr_1", projectId: "proj_1", environment: null },
      {
        experimental_panel: { openTab },
      },
    );
    fireEvent.click(rows.getByText("thr_1:delegation:call-1"));
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        tab: { id: "subagents", context: { kind: "thread" }, availability: "fixed" },
        target: { subagentId: "call-1" },
      }),
    );
    expect(expandInPlace).not.toHaveBeenCalled();

    fireEvent.click(rows.getByText("thr_1:command:call-2"));
    fireEvent.click(rows.getByText("thr_2:delegation:call-3"));
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(expandInPlace).toHaveBeenCalledTimes(2);
    slot.lifecycle.unmount();
  });

  it("marks the agent that a call id from the thread launched", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const reviewer = sampleListResult().subagents[1]!;
    const tabSlot = app.tabs.find((t) => t.id === "subagents")!;
    const tab = renderSlot(
      { component: tabSlot.component as React.ComponentType<{ threadId: string }> },
      { threadId: "thr_1" },
      {
        rpc: {
          listSubagents: () => sampleListResult(),
          // The server knows the agent by any of its calls.
          getSubagentDetail: (input: unknown) =>
            (input as { subagentId: string }).subagentId === "call-1"
              ? {
                  ...sampleWorkerDetail(),
                  detail: { ...sampleWorkerDetail().detail!, summary: reviewer },
                }
              : { threadId: "thr_1", detail: null, hostWarning: null },
        },
        experimental_fixedTabTarget: {
          tabId: "subagents",
          target: { subagentId: "call-1" },
        },
      },
    );
    const pill = (await tab.findAllByRole("button", { name: /Code Reviewer/ }))[0]!;
    await waitFor(() => expect(pill.className).toContain("bg-secondary"));
    tab.lifecycle.unmount();
  });

  it("reads a list on screen again every minute, for the host to keep watching", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const slot = renderSlot(
        app.threadInfoSections[0]!,
        { threadId: "thr_1" } as never,
        { rpc: { listSubagents: () => sampleListResult() } },
      );
      await slot.findByText("Code Reviewer");
      const reads = () =>
        slot.inspection.rpcCalls.filter(({ method }) => method === "listSubagents").length;
      expect(reads()).toBe(1);
      act(() => void vi.advanceTimersByTime(60_000));
      await waitFor(() => expect(reads()).toBe(2));
      slot.lifecycle.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens exactly the agent it is told to, listed or not", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const tabSlot = app.tabs.find((t) => t.id === "subagents")!;
    const open = (subagentId: string) =>
      renderSlot(
        { component: tabSlot.component as React.ComponentType<{ threadId: string }> },
        { threadId: "thr_1" },
        {
          rpc: {
            listSubagents: () => sampleListResult(),
            getSubagentDetail: (input: unknown) =>
              (input as { subagentId: string }).subagentId === "worker-1"
                ? sampleWorkerDetail()
                : { threadId: "thr_1", detail: null, hostWarning: null },
          },
          experimental_fixedTabTarget: { tabId: "subagents", target: { subagentId } },
        },
      );

    const worker = open("worker-1");
    expect(await worker.findByText("All 120 modules analyzed cleanly.")).toBeTruthy();
    worker.lifecycle.unmount();

    const gone = open("agent-gone");
    expect(await gone.findByText(/Nothing is known about this subagent/)).toBeTruthy();
    gone.lifecycle.unmount();
  });

  it("offers to unfold only the tool calls that have something to show", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const tabSlot = app.tabs.find((t) => t.id === "subagents")!;
    const result = sampleWorkerDetail();
    const [call] = result.detail!.steps[0]!.toolCalls;
    result.detail!.steps[0]!.toolCalls = [
      { ...call!, id: "silent", summary: "silent.json", outputPreview: null },
      { ...call!, id: "loud", summary: "loud.json", outputPreview: "12 lines" },
    ];
    const slot = renderSlot(
      { component: tabSlot.component as React.ComponentType<{ threadId: string }> },
      { threadId: "thr_1" },
      {
        rpc: {
          listSubagents: () => sampleListResult(),
          getSubagentDetail: () => result,
        },
      },
    );
    fireEvent.click(await slot.findByRole("button", { name: /Worked for/ }));
    expect(slot.getByText("loud.json").closest("button")).toBeTruthy();
    expect(slot.getByText("silent.json").closest("button")).toBeNull();
    slot.lifecycle.unmount();
  });

  it("hands text selected in a subagent's message to the thread's own selection menu", async () => {
    const onSelectProse = vi.fn();
    const HostMessage = (_props: { onSelectProse: typeof onSelectProse }) => (
      <div data-markdown-preview="">Main thread message</div>
    );
    const Panel = ({ children }: { children: React.ReactNode }) => {
      const container = React.useRef<HTMLDivElement>(null);
      useSelectionActions("thr_1", container);
      return <div ref={container}>{children}</div>;
    };
    const view = render(
      <>
        <div data-timeline-row-list="top-level">
          <div data-timeline-row-id="thr_1:assistant:m1">
            <HostMessage onSelectProse={onSelectProse} />
          </div>
        </div>
        <Panel>
          <AgentMessage threadId="thr_1" messageId="sub-1" content="Agent result" />
        </Panel>
        <p>{" "}</p>
        <p>Below the message</p>
      </>,
    );
    const rect = new DOMRect(10, 20, 80, 16);
    Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
    const message = view.getByText("Agent result");
    window.getSelection()!.selectAllChildren(message);
    fireEvent.pointerUp(document.body, { clientX: 40, clientY: 30 });
    await waitFor(() => {
      expect(onSelectProse).toHaveBeenCalledWith(
        expect.objectContaining({ text: "Agent result", rect }),
      );
    });

    // Dragged past the end, still only the message's text; then into other text.
    const range = document.createRange();
    range.setStart(message, 0);
    range.setEndBefore(view.getByText("Below the message"));
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    fireEvent.pointerUp(message);
    await waitFor(() => expect(onSelectProse).toHaveBeenCalledTimes(2));

    range.setEndAfter(view.getByText("Below the message"));
    fireEvent.pointerUp(message);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onSelectProse).toHaveBeenCalledTimes(2);
  });

  it("counts a live agent's time from its start, not from its last progress report", () => {
    const startedAt = new Date(Date.now() - 90_000).toISOString();
    expect(formatDuration(2_000, startedAt, "running")).toBe("1m 30s");
    expect(formatDuration(2_000, startedAt, "completed")).toBe("2s");
  });

  it("keeps a live agent's time ticking between events", () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-02T10:00:05.000Z") });
    try {
      const live = sampleListResult().subagents[0]!;
      const view = render(<Duration of={live} />);
      expect(view.container.textContent).toBe("5s");
      act(() => void vi.advanceTimersByTime(3_000));
      expect(view.container.textContent).toBe("8s");
    } finally {
      vi.useRealTimers();
    }
  });

  it("heads the Context Card and the Info section with the same label and agent count", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    for (const section of [
      app.threadContextCardSections.find((s) => s.id === "subagents")!,
      app.threadInfoSections.find((s) => s.id === "subagents")!,
    ]) {
      const slot = renderSlot(
        section,
        { threadId: "thr_1", projectId: "proj_1", environment: null },
        { rpc: { listSubagents: () => sampleListResult() } },
      );
      const heading = (await slot.findByText("Subagents")).closest("h3")!;
      expect(heading.querySelector("svg, [data-icon]")).toBeTruthy();
      expect(heading.parentElement!.textContent).toContain("2");
      slot.lifecycle.unmount();
    }
  });

  it("tells in both lists how long an agent ran and when it ended", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const [running, finished] = sampleListResult().subagents;
    const minutesAgo = (n: number) =>
      new Date(Date.now() - n * 60_000 - 1_000).toISOString();
    const list = {
      ...sampleListResult(),
      subagents: [
        { ...running!, startedAt: minutesAgo(3) },
        { ...finished!, finishedAt: minutesAgo(125) },
      ],
    };
    for (const section of [
      app.threadContextCardSections.find((s) => s.id === "subagents")!,
      app.threadInfoSections.find((s) => s.id === "subagents")!,
    ]) {
      const slot = renderSlot(
        section,
        { threadId: "thr_1", projectId: "proj_1", environment: null },
        { rpc: { listSubagents: () => list } },
      );
      expect(await slot.findByText("1m 12s · 2h ago")).toBeTruthy();
      expect(slot.getByTitle(/Ran 1m 12s, ended /)).toBeTruthy();
      expect(slot.getByText(/^Running 3m/)).toBeTruthy();
      slot.lifecycle.unmount();
    }
  });

  it("draws the same status icon in the Context Card and the Info section", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const base = sampleListResult().subagents[1]!;
    const statuses = ["running", "completed", "failed", "unknown"] as const;
    const list: SubagentsListResult = {
      ...sampleListResult(),
      subagents: statuses.map((status) => ({ ...base, id: status, status })),
    };
    const sections = [
      app.threadContextCardSections.find((s) => s.id === "subagents")!,
      app.threadInfoSections.find((s) => s.id === "subagents")!,
    ];
    for (const section of sections) {
      const slot = renderSlot(
        section,
        { threadId: "thr_1", projectId: "proj_1", environment: null },
        { rpc: { listSubagents: () => list } },
      );
      for (const label of ["Running", "Done", "Failed", "Unknown"]) {
        expect((await slot.findAllByLabelText(label)).length).toBeGreaterThan(0);
      }
      slot.lifecycle.unmount();
    }
  });

  it("renders Subagents tab with switcher, thinking, tool calls, drill-down into workers, and Back breadcrumb", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const tabSlot = app.tabs.find(
      (t) =>
        t.id === "subagents" &&
        t.availability === "fixed" &&
        t.context.kind === "thread",
    );
    expect(tabSlot).toBeDefined();
    if (
      !tabSlot ||
      tabSlot.availability !== "fixed" ||
      tabSlot.context.kind !== "thread"
    ) {
      throw new Error("Expected fixed thread tab");
    }

    const slot = renderSlot(
      { component: tabSlot.component as React.ComponentType<{ threadId: string; environment: { id: string } | null }> },
      { threadId: "thr_1", environment: { id: "env_1" } },
      {
        settings: { autoExpandThinking: "all" },
        rpc: {
          listSubagents: () => sampleListResult(),
          getSubagentDetail: (input: unknown) => {
            const { subagentId } = input as { subagentId: string };
            if (subagentId === "worker-1") return sampleWorkerDetail();
            return sampleWorkflowDetail();
          },
        },
      },
    );

    // Defaults to newest running item (workflow) and shows its worker list
    expect(await slot.findByText("Analyze batch 001")).toBeTruthy();

    // Drill down into worker
    fireEvent.click(slot.getByText("Analyze batch 001"));

    // A finished agent shows its result with the activity folded
    const worked = await slot.findByRole("button", { name: /Worked for 28s/ });
    expect(worked.getAttribute("aria-expanded")).toBe("false");
    expect(slot.getByText("All 120 modules analyzed cleanly.")).toBeTruthy();
    expect(slot.queryByText("read_file")).toBeNull();

    fireEvent.click(worked);
    expect(
      await slot.findByText("Checking module dependencies and export boundaries carefully."),
    ).toBeTruthy();
    expect(slot.getByText("read_file")).toBeTruthy();
    fireEvent.click(slot.getByRole("button", { name: /Worked for 28s/ }));
    expect(slot.queryByText("read_file")).toBeNull();

    // Back breadcrumb returns to parent workflow
    const backBtn = slot.getByRole("button", { name: /Back to Analyze project modules/i });
    fireEvent.click(backBtn);
    expect(await slot.findByText("[phase] Static Module Analysis")).toBeTruthy();

    slot.lifecycle.unmount();
  });

  it("clears stale Thread A data on thread switch and formats unknown status & partial tokens cleanly (Important #4 & Minor #8)", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const infoSlot = app.threadInfoSections.find((s) => s.id === "subagents")!;

    // 1. Unknown status renders aria-label="Unknown" (not "Completed")
    const unknownSlot = renderSlot(
      infoSlot,
      { threadId: "thr_unknown", projectId: "proj_1", environment: null },
      {
        rpc: {
          listSubagents: () => ({
            threadId: "thr_unknown",
            providerId: "agy",
            truncated: false,
            hostWarning: null,
            subagents: [
              {
                ...sampleListResult().subagents[1]!,
                id: "sub-unk",
                status: "unknown",
              },
            ],
          }),
        },
      },
    );
    expect(await unknownSlot.findByLabelText("Unknown")).toBeTruthy();
    unknownSlot.lifecycle.unmount();

    // 2. Switching threadId in SubagentsPanelTab from Thread A to failing Thread B must NOT keep Thread A's items
    const tabSlot = app.tabs.find(
      (t) =>
        t.id === "subagents" &&
        t.availability === "fixed" &&
        t.context.kind === "thread",
    )!;
    const TabComponent = tabSlot.component as React.ComponentType<{
      threadId: string;
      environment: { id: string } | null;
    }>;
    const slot = renderSlot(
      { component: TabComponent },
      { threadId: "thr_A", environment: { id: "env_1" } },
      {
        rpc: {
          listSubagents: (input: unknown) => {
            const { threadId } = input as { threadId: string };
            if (threadId === "thr_A") return sampleListResult();
            throw new Error("Thread B unreachable");
          },
          getSubagentDetail: () => sampleWorkflowDetail(),
        },
      },
    );

    expect(await slot.findByText("Analyze batch 001")).toBeTruthy();

    // Re-render mounted tab with Thread B
    slot.rerender(
      <TabComponent
        threadId="thr_B"
        environment={{ id: "env_2" }}
      />,
    );

    expect(await slot.findByText(/Thread B unreachable/)).toBeTruthy();
    expect(slot.queryByText("Analyze batch 001")).toBeNull();
    slot.lifecycle.unmount();
  });

  it("opens Task prompt in a dedicated side-panel action tab with Preview/Raw toggle and sanitized .md filename", async () => {
    expect(makePromptFilename("Final Branch Code Reviewer")).toBe(
      "final-branch-code-reviewer-prompt.md",
    );
    expect(makePromptFilename("   ")).toBe("task-prompt.md");

    const app = await loadPluginApp(() => import("../app.js"));
    const tabSlot = app.tabs.find(
      (t) =>
        t.id === "subagents" &&
        t.availability === "fixed" &&
        t.context.kind === "thread",
    )!;
    const promptTabSlot = app.tabs.find(
      (t) =>
        t.id === "task-prompt" &&
        t.availability === "action" &&
        t.context.kind === "thread",
    );
    expect(promptTabSlot).toBeDefined();

    const openTab = vi.fn(() => true);
    const slot = renderSlot(
      {
        component: tabSlot.component as React.ComponentType<{
          threadId: string;
          environment: { id: string } | null;
        }>,
      },
      { threadId: "thr_md", environment: { id: "env_1" } },
      {
        experimental_panel: { openTab },
        rpc: {
          listSubagents: () => sampleListResult(),
          getSubagentDetail: () => sampleWorkflowDetail(),
        },
      },
    );

    const openTabBtn = await slot.findByRole("button", {
      name: /Open Task prompt in new tab/i,
    });
    fireEvent.click(openTabBtn);

    expect(openTab).toHaveBeenCalledWith({
      tab: {
        id: "task-prompt",
        context: { kind: "thread" },
        availability: "action",
      },
      params: {
        subagentId: "wf-1",
        title: "Analyze project modules",
      },
      title: "analyze-project-modules-prompt.md",
    });
    slot.lifecycle.unmount();

    // Render the dedicated action tab itself and verify filename, content, and Preview/Raw switch
    const promptSlot = renderSlot(
      {
        component: promptTabSlot!.component as React.ComponentType<{
          threadId: string;
          environment: { id: string } | null;
          params: Record<string, string> | null;
        }>,
      },
      {
        threadId: "thr_md",
        environment: { id: "env_1" },
        params: { subagentId: "wf-1", title: "Analyze project modules" },
      },
      {
        experimental_panel: { openTab },
        rpc: {
          listSubagents: () => sampleListResult(),
          getSubagentDetail: () => sampleWorkflowDetail(),
        },
      },
    );

    expect(
      await promptSlot.findByText("analyze-project-modules-prompt.md"),
    ).toBeTruthy();
    expect(
      await promptSlot.findByText(/Workflow script: \/tmp\/analyze\.py/),
    ).toBeTruthy();

    const rawBtn = promptSlot.getByRole("button", { name: /^Raw$/i });
    fireEvent.click(rawBtn);
    expect(rawBtn.getAttribute("aria-pressed")).toBe("true");

    promptSlot.lifecycle.unmount();
  });
});
