import { describe, expect, it } from "vitest";
import {
  LIMITS,
  sortSubagents,
  subagentDetailSchema,
  subagentSummarySchema,
  truncateText,
  type SubagentSummary,
} from "../src/types.js";
import { hostContract, hostSignals, serverRpcContract } from "../contract.js";

function makeSummary(overrides: Partial<SubagentSummary> = {}): SubagentSummary {
  return {
    id: "sub-1",
    parentId: null,
    source: "agy",
    kind: "subagent",
    title: "Code Reviewer",
    subagentType: "research",
    model: "gemini-4-hydrogen-tiered-xhigh",
    status: "completed",
    startedAt: "2026-12-02T10:00:00.000Z",
    finishedAt: "2026-12-02T10:01:00.000Z",
    durationMs: 60_000,
    stepCount: 5,
    toolCallCount: 4,
    childCount: 0,
    runningChildCount: 0,
    latestActivity: "Completed",
    tokens: { input: 1000, output: 500, cacheRead: 200 },
    ...overrides,
  };
}

describe("src/types.ts helpers & bounds", () => {
  it("enforces exact spec limits", () => {
    expect(LIMITS.maxTopLevel).toBe(100);
    expect(LIMITS.maxChildren).toBe(200);
    expect(LIMITS.maxSteps).toBe(200);
    expect(LIMITS.maxThinkingBytes).toBe(16 * 1024);
    expect(LIMITS.maxPromptOrOutputBytes).toBe(32 * 1024);
    expect(LIMITS.maxToolSummaryChars).toBe(512);
    expect(LIMITS.maxToolOutputBytes).toBe(4 * 1024);
  });

  it("truncates UTF-8 multibyte text cleanly within maxBytes", () => {
    const cyrillic = "Привет мир 🚀 ".repeat(50);
    const res = truncateText(cyrillic, 64);
    expect(Buffer.byteLength(res, "utf8")).toBeLessThanOrEqual(64);
    expect(res).toMatch(/^Привет.*…$/u);
    // Must not contain U+FFFD replacement char from broken surrogates
    expect(res).not.toContain("\uFFFD");

    expect(truncateText("hello", 64)).toBe("hello");
  });

  it("sorts running subagents first, then newest startedAt descending", () => {
    const items = [
      makeSummary({ id: "done-old", status: "completed", startedAt: "2026-12-02T09:00:00Z" }),
      makeSummary({ id: "run-old", status: "running", startedAt: "2026-12-02T09:30:00Z" }),
      makeSummary({ id: "done-new", status: "completed", startedAt: "2026-12-02T11:00:00Z" }),
      makeSummary({ id: "run-new", status: "running", startedAt: "2026-12-02T10:30:00Z" }),
      makeSummary({ id: "fail-mid", status: "failed", startedAt: "2026-12-02T10:45:00Z" }),
    ];
    const sorted = sortSubagents(items);
    expect(sorted.map((x) => x.id)).toEqual([
      "run-new",
      "run-old",
      "done-new",
      "fail-mid",
      "done-old",
    ]);
  });

  it("validates SubagentSummary and SubagentDetail schemas strictly", () => {
    const summary = makeSummary();
    expect(subagentSummarySchema.parse(summary)).toEqual(summary);

    const detail = {
      summary,
      turns: [
        {
          index: 1,
          prompt: "Audit the code",
          startedAt: summary.startedAt,
          durationMs: summary.durationMs,
          finalOutput: "All good",
        },
      ],
      steps: [
        {
          index: 1,
          turnIndex: 1,
          timestamp: "2026-12-02T10:00:05.000Z",
          status: "completed" as const,
          model: "gemini-4-hydrogen-tiered-xhigh",
          thinking: "Let me read the files first.",
          text: null,
          toolCalls: [
            {
              id: "tc-1",
              name: "read_file",
              summary: "app.py",
              status: "completed" as const,
              durationMs: 120,
              outputPreview: "import os",
            },
          ],
        },
      ],
      children: [],
    };
    expect(subagentDetailSchema.parse(detail)).toEqual(detail);
    expect(() =>
      subagentSummarySchema.parse({ ...summary, kind: "background-task" }),
    ).toThrow();
  });

  it("defines hostContract, hostSignals, and serverRpcContract with expected methods", () => {
    expect(Object.keys(hostContract).sort()).toEqual([
      "getHostSubagentDetail",
      "listHostSubagents",
      "readClaudePrompt",
    ]);
    expect(Object.keys(hostSignals)).toEqual(["changed"]);
    expect(Object.keys(serverRpcContract).sort()).toEqual([
      "getSubagentDetail",
      "listSubagents",
    ]);
  });
});
