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
import { Duration } from "../src/components/Duration.js";
import { formatDuration } from "../src/components/format.js";
import {
  makePromptFilename,
  promptMarkdown,
} from "../src/components/TaskPromptViewer.js";

afterEach(() => {
  cleanup();
});

function sampleListResult(): SubagentsListResult {
  return {
    threadId: "thr_1",
    providerId: "agy",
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
      turns: [
        {
          index: 1,
          prompt: "Workflow script: /tmp/analyze.py",
          startedAt: wf.startedAt,
          durationMs: wf.durationMs,
          finalOutput: null,
        },
      ],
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
      turns: [
        {
          index: 1,
          prompt: "Analyze 120 project modules",
          startedAt: worker.startedAt,
          durationMs: worker.durationMs,
          finalOutput: "All 120 modules analyzed cleanly.",
        },
      ],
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
          // "Ran 2 subagents", which unfolds into them.
          "thr_1:turn-1:work-summary:thr_1:delegation:call-1",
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
    fireEvent.click(rows.getByText(/work-summary/));
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(expandInPlace).toHaveBeenCalledTimes(3);
    slot.lifecycle.unmount();
  });

  it("opens an agent that has no steps yet, and folds the row that bb unfolded for one at work", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const openTab = vi.fn((_: unknown) => true);
    const toggle = vi.fn();
    const rows = render(
      <>
        <div data-timeline-row-id="thr_1:delegation:new">
          <span>No steps yet</span>
        </div>
        <div data-timeline-row-id="thr_1:delegation:busy">
          <button type="button" aria-expanded={true} onClick={toggle}>
            At work
          </button>
          <p>Its output</p>
          <div data-timeline-row-id="thr_1:command:step">
            <button type="button" aria-expanded={false} onClick={toggle}>
              Its step
            </button>
          </div>
        </div>
      </>,
    );
    const slot = renderSlot(
      app.threadHeaderRows.find((s) => s.id === "visible-thread")!,
      { threadId: "thr_1", projectId: "proj_1", environment: null },
      { experimental_panel: { openTab } },
    );
    fireEvent.click(rows.getByText("No steps yet"));
    expect(openTab).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: { subagentId: "new" } }),
    );
    fireEvent.click(rows.getByText("At work"));
    expect(openTab).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: { subagentId: "busy" } }),
    );
    expect(toggle).toHaveBeenCalledTimes(1);

    fireEvent.click(rows.getByText("Its output"));
    fireEvent.click(rows.getByText("Its step"));
    expect(openTab).toHaveBeenCalledTimes(2);
    expect(toggle).toHaveBeenCalledTimes(2);
    slot.lifecycle.unmount();
  });

  it("opens a running agent clicked above the composer, and leaves the rest of that strip to bb", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const openTab = vi.fn(() => true);
    const bbClick = vi.fn();
    // As bb draws it: alone on one line, or in a list under a toggle.
    const strip = render(
      <section aria-label="Background activity" onClick={bbClick}>
        <div aria-label='Background agent: Check "a\b"'>
          <span title='Check "a\b"'>Check a</span>
          <span>4m 17s</span>
          <button type="button">Stop agent</button>
        </div>
        <button type="button" aria-expanded={true}>
          <span title="Second">Running 2 background activities</span>
        </button>
        <div id="thread-background-commands-card-body">
          {["Second", "npm test", "Finished"].map((title) => (
            <div key={title}>
              <span title={title}>{title}</span>
              <span>time of {title}</span>
            </div>
          ))}
        </div>
      </section>,
    );
    const [running, finished] = sampleListResult().subagents;
    const slot = renderSlot(
      app.threadHeaderRows.find((s) => s.id === "visible-thread")!,
      { threadId: "thr_1", projectId: "proj_1", environment: null },
      {
        experimental_panel: { openTab },
        rpc: {
          listSubagents: () => ({
            ...sampleListResult(),
            subagents: [
              { ...running!, id: "a", title: 'Check "a\\b"' },
              { ...running!, id: "b", title: "Second" },
              { ...finished!, id: "c", title: "Finished" },
            ],
          }),
        },
      },
    );
    await waitFor(() => expect(slot.container.querySelector("style")).toBeTruthy());

    const opened = (text: string) => {
      openTab.mockClear();
      bbClick.mockClear();
      fireEvent.click(strip.getByText(text));
      expect(bbClick).toHaveBeenCalledTimes(openTab.mock.calls.length ? 0 : 1);
      return openTab.mock.calls.map(
        ([tab]: unknown[]) => (tab as { target: { subagentId: string } }).target.subagentId,
      );
    };
    expect(opened("Check a")).toEqual(["a"]);
    expect(opened("4m 17s")).toEqual(["a"]);
    expect(opened("Second")).toEqual(["b"]);
    expect(opened("time of Second")).toEqual(["b"]);
    for (const other of ["Stop agent", "Running 2 background activities", "npm test", "Finished"]) {
      expect(opened(other)).toEqual([]);
    }

    const hovered = slot.container.querySelector("style")!.textContent!.match(/:is\((.*)\) \{/u)![1]!;
    expect(
      Array.from(strip.container.querySelectorAll(hovered), (line) => line.textContent),
    ).toEqual(["Check a4m 17sStop agent", "Secondtime of Second"]);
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
      expect(await slot.findByText("1m 12s")).toBeTruthy();
      expect(slot.getByText("2h ago")).toBeTruthy();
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

  it("heads an agent with who it is and how much it did, and says when old steps are missing", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const tab = app.tabs.find((t) => t.id === "subagents")!;
    const result = sampleWorkerDetail();
    Object.assign(result.detail!.summary, {
      status: "running",
      stepCount: 251,
      toolCallCount: 240,
      tokens: { input: 12000, output: 1400, cacheRead: 4000 },
    });
    const slot = renderSlot(
      { component: tab.component as React.ComponentType<{ threadId: string; environment: null }> },
      { threadId: "thr_1", environment: null },
      {
        rpc: {
          listSubagents: () => sampleListResult(),
          getSubagentDetail: () => result,
        },
      },
    );
    const heading = await slot.findByRole("heading", { name: "Analyze batch 001" });
    expect(heading.nextElementSibling?.textContent).toBe(
      "research · gemini-4-hydrogen-tiered-high",
    );
    const counts = Array.from(slot.container.querySelectorAll("dl > div"));
    expect(
      counts.map((count) => [
        count.querySelector("dd")?.textContent,
        count.querySelector("dt")?.textContent,
        count.getAttribute("title"),
      ]),
    ).toEqual([
      ["240", "tool calls", null],
      ["13.4k", "tokens", "12.0k in · 1.4k out · 4.0k cached"],
    ]);
    expect(slot.getByText("The last 1 of 251 steps")).toBeTruthy();
    slot.lifecycle.unmount();
  });

  it("shows each turn of a resumed agent with its own prompt, time and report", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const tab = app.tabs.find((t) => t.id === "subagents")!;
    const show = (status: "running" | "completed") => {
      const { detail, ...rest } = sampleWorkerDetail();
      const [first] = detail!.turns;
      const [step] = detail!.steps;
      return renderSlot(
        { component: tab.component as React.ComponentType<{ threadId: string; environment: null }> },
        { threadId: "thr_1", environment: null },
        {
          experimental_panel: { openTab },
          rpc: {
            listSubagents: () => sampleListResult(),
            getSubagentDetail: () => ({
              ...rest,
              detail: {
                ...detail!,
                summary: { ...detail!.summary, status, durationMs: 93_000 },
                turns: [
                  first!,
                  {
                    index: 2,
                    prompt: "Look at the fix",
                    startedAt: new Date().toISOString(),
                    durationMs: status === "running" ? null : 65_000,
                    finalOutput: "The fix is fine.",
                  },
                ],
                steps: [step!, { ...step!, index: 2, turnIndex: 2, text: "The fix is fine." }],
              },
            }),
          },
        },
      );
    };
    const openTab = vi.fn(() => true);

    const done = show("completed");
    await done.findByText("Turn 1");
    const text = done.container.textContent!;
    const order = [
      "Turn 1",
      "Task prompt",
      "Worked for 28s",
      "All 120 modules analyzed cleanly.",
      "Turn 2",
      "Follow-up prompt",
      "Worked for 1m 5s",
      "The fix is fine.",
    ].map((part) => text.indexOf(part));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const counts = Array.from(done.container.querySelectorAll("dl > div"));
    expect(counts.map((count) => count.querySelector("dt")?.textContent)).toContain("turns");
    expect(counts[0]?.querySelector("dd")?.textContent).toBe("2");

    const firstTurn = done.getByRole("button", { name: "Turn 1" });
    fireEvent.click(firstTurn);
    expect(firstTurn.getAttribute("aria-expanded")).toBe("false");
    expect(done.queryByText("All 120 modules analyzed cleanly.")).toBeNull();
    expect(done.queryByRole("button", { name: "Task prompt" })).toBeNull();
    expect(done.getByText("The fix is fine.")).toBeTruthy();
    fireEvent.click(firstTurn);
    expect(done.getByText("All 120 modules analyzed cleanly.")).toBeTruthy();

    fireEvent.click(done.getByRole("button", { name: "Follow-up prompt" }));
    expect(done.getByText("Look at the fix")).toBeTruthy();
    fireEvent.click(done.getAllByRole("button", { name: /Open Final output/ })[1]!);
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ section: "output", turn: 2 }),
        title: "analyze-batch-001-output-2.md",
      }),
    );
    done.lifecycle.unmount();

    // The first report stays in sight while the second turn is under way.
    const live = show("running");
    expect(await live.findByText("All 120 modules analyzed cleanly.")).toBeTruthy();
    const worked = live.getByRole("button", { name: /Worked for 28s/ });
    expect(worked.getAttribute("aria-expanded")).toBe("false");
    const working = live.getByRole("button", { name: /^Working/ });
    expect(working.getAttribute("aria-expanded")).toBe("true");
    expect(live.getAllByRole("button", { name: /Open Final output/ })).toHaveLength(1);
    live.lifecycle.unmount();
  });

  it("waits for fresh data when the window still holds what another version of the plugin sent", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const tab = app.tabs.find((t) => t.id === "subagents")!;
    const fresh = sampleWorkerDetail();
    const { turns, ...rest } = fresh.detail!;
    let answer: unknown = {
      ...fresh,
      detail: { ...rest, prompt: turns[0]!.prompt, finalOutput: turns[0]!.finalOutput },
    };
    const slot = renderSlot(
      { component: tab.component as React.ComponentType<{ threadId: string; environment: null }> },
      { threadId: "thr_1", environment: null },
      {
        rpc: {
          listSubagents: () => sampleListResult(),
          getSubagentDetail: () => answer as SubagentDetailResult,
        },
      },
    );
    await waitFor(() =>
      expect(slot.inspection.rpcCalls.some((c) => c.method === "getSubagentDetail")).toBe(true),
    );
    await act(() => new Promise<void>((done) => setTimeout(done, 20)));
    expect(slot.getByText("Loading subagent details…")).toBeTruthy();
    answer = fresh;
    fireEvent.click(slot.getByRole("button", { name: "Refresh subagents" }));
    expect(await slot.findByText("All 120 modules analyzed cleanly.")).toBeTruthy();
    slot.lifecycle.unmount();
  });

  it("copies a report and shows a check mark for two seconds, or keeps the icon when it could not", async () => {
    const app = await loadPluginApp(() => import("../app.js"));
    const tab = app.tabs.find((t) => t.id === "subagents")!;
    const show = (works: boolean) =>
      renderSlot(
        { component: tab.component as React.ComponentType<{ threadId: string; environment: null }> },
        { threadId: "thr_1", environment: null },
        {
          experimental_copyToClipboard: async () => works,
          rpc: {
            listSubagents: () => sampleListResult(),
            getSubagentDetail: () => sampleWorkerDetail(),
          },
        },
      );

    const slot = show(true);
    const button = await slot.findByRole("button", { name: "Copy output" });
    vi.useFakeTimers();
    try {
      await act(async () => void fireEvent.click(button));
      expect(button.textContent).toBe("Copied");
      expect(slot.inspection.experimental_clipboardWrites).toEqual([
        { text: "All 120 modules analyzed cleanly." },
      ]);
      act(() => void vi.advanceTimersByTime(2_000));
      expect(button.textContent).toBe("Copy");
    } finally {
      vi.useRealTimers();
    }
    slot.lifecycle.unmount();

    const denied = show(false);
    const failing = await denied.findByRole("button", { name: "Copy output" });
    await act(async () => void fireEvent.click(failing));
    expect(failing.textContent).toBe("Copy");
    denied.lifecycle.unmount();
  });

  it("keeps a prompt's shell variables and line breaks, and leaves its code alone", () => {
    expect(promptMarkdown('Scripts go to $TMPDIR.\nFirst: export PATH="$HOME/bin"')).toBe(
      'Scripts go to \\$TMPDIR.  \nFirst: export PATH="\\$HOME/bin"',
    );
    const code = "`echo $A $B`";
    expect(promptMarkdown(code)).toBe(code);
    const block = "```sh\necho $A\necho $B\n```";
    expect(promptMarkdown(block)).toBe(block);
    expect(promptMarkdown("costs \\$5")).toBe("costs \\$5");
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
    expect(makePromptFilename("Review", "output", 2)).toBe("review-output-2.md");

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
        turn: 1,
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
