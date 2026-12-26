import { z } from "zod";

export const LIMITS = {
  maxTopLevel: 100,
  maxChildren: 200,
  maxSteps: 200,
  maxThinkingBytes: 16 * 1024,
  maxPromptOrOutputBytes: 32 * 1024,
  maxToolSummaryChars: 512,
  maxTitleChars: 200,
  maxActivityChars: 160,
  maxToolOutputBytes: 4 * 1024,
  maxNestingDepth: 3,
} as const;

export const subagentStatusSchema = z.enum([
  "running",
  "completed",
  "failed",
  "unknown",
]);
export type SubagentStatus = z.infer<typeof subagentStatusSchema>;

export const subagentSourceSchema = z.enum([
  "bb-events",
  "agy",
  "opencode",
  "kimi-code",
  "zcode",
]);
export type SubagentSource = z.infer<typeof subagentSourceSchema>;

export const subagentKindSchema = z.enum(["subagent", "workflow"]);
export type SubagentKind = z.infer<typeof subagentKindSchema>;

export const subagentTokensSchema = z
  .object({
    input: z.number().int().nonnegative().nullable(),
    output: z.number().int().nonnegative().nullable(),
    cacheRead: z.number().int().nonnegative().nullable(),
    /** Given instead by a source that does not tell them apart. */
    total: z.number().int().nonnegative().optional(),
  })
  .strict();
export type SubagentTokens = z.infer<typeof subagentTokensSchema>;

export const subagentSummarySchema = z
  .object({
    id: z.string().min(1),
    parentId: z.string().min(1).nullable(),
    source: subagentSourceSchema,
    kind: subagentKindSchema,
    title: z.string(),
    subagentType: z.string().nullable(),
    model: z.string().nullable(),
    status: subagentStatusSchema,
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    durationMs: z.number().int().nonnegative().nullable(),
    stepCount: z.number().int().nonnegative(),
    toolCallCount: z.number().int().nonnegative(),
    childCount: z.number().int().nonnegative(),
    runningChildCount: z.number().int().nonnegative(),
    latestActivity: z.string().nullable(),
    tokens: subagentTokensSchema.nullable(),
  })
  .strict();
export type SubagentSummary = z.infer<typeof subagentSummarySchema>;

export const subagentToolCallStatusSchema = z.enum([
  "running",
  "completed",
  "failed",
]);
export type SubagentToolCallStatus = z.infer<typeof subagentToolCallStatusSchema>;

export const subagentToolCallSchema = z
  .object({
    id: z.string().min(1),
    name: z.string(),
    summary: z.string(),
    status: subagentToolCallStatusSchema,
    durationMs: z.number().int().nonnegative().nullable(),
    outputPreview: z.string().nullable(),
    exitCode: z.number().int().nullable().optional(),
  })
  .strict();
export type SubagentToolCall = z.infer<typeof subagentToolCallSchema>;

export const subagentStepSchema = z
  .object({
    index: z.number().int().nonnegative(),
    turnIndex: z.number().int().positive(),
    timestamp: z.string().nullable(),
    status: subagentToolCallStatusSchema,
    model: z.string().nullable(),
    thinking: z.string().nullable(),
    thinkingMs: z.number().int().nonnegative().nullable().optional(),
    text: z.string().nullable(),
    toolCalls: z.array(subagentToolCallSchema),
  })
  .strict();
export type SubagentStep = z.infer<typeof subagentStepSchema>;

export const subagentDetailSchema = z
  .object({
    summary: subagentSummarySchema,
    prompt: z.string().nullable(),
    finalOutput: z.string().nullable(),
    steps: z.array(subagentStepSchema),
    children: z.array(subagentSummarySchema),
    truncated: z.boolean(),
  })
  .strict();
export type SubagentDetail = z.infer<typeof subagentDetailSchema>;

export const subagentsListResultSchema = z
  .object({
    threadId: z.string().min(1),
    providerId: z.string().nullable(),
    subagents: z.array(subagentSummarySchema),
    truncated: z.boolean(),
    hostWarning: z.string().nullable(),
  })
  .strict();
export type SubagentsListResult = z.infer<typeof subagentsListResultSchema>;

export const subagentDetailResultSchema = z
  .object({
    threadId: z.string().min(1),
    detail: subagentDetailSchema.nullable(),
    hostWarning: z.string().nullable(),
  })
  .strict();
export type SubagentDetailResult = z.infer<typeof subagentDetailResultSchema>;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { ignoreBOM: true });

/**
 * Truncates a string so its UTF-8 encoding does not exceed `maxBytes`, never
 * splitting a character. The result is a string of its own: a slice would keep
 * the whole original in memory.
 */
export function truncateText(
  text: string,
  maxBytes: number,
): { value: string; truncated: boolean } {
  if (maxBytes <= 0) {
    return { value: "", truncated: text.length > 0 };
  }
  if (textEncoder.encode(text).byteLength <= maxBytes) {
    return { value: text, truncated: false };
  }
  const suffix = "…";
  const suffixBytes = textEncoder.encode(suffix).byteLength;
  const kept = new Uint8Array(Math.max(0, maxBytes - suffixBytes));
  const { written } = textEncoder.encodeInto(text, kept);
  return {
    value:
      written > 0 ? textDecoder.decode(kept.subarray(0, written)) + suffix : "",
    truncated: true,
  };
}

export function truncateChars(text: string, maxChars: number): string {
  const chars = Array.from(text);
  return chars.length <= maxChars
    ? text
    : `${chars.slice(0, maxChars - 1).join("")}…`;
}

function timestampMs(iso: string | null): number {
  if (iso === null) return -1;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : -1;
}

export function sortSubagents(items: readonly SubagentSummary[]): SubagentSummary[] {
  return [...items].sort((a, b) => {
    const aRunning = a.status === "running" ? 1 : 0;
    const bRunning = b.status === "running" ? 1 : 0;
    if (aRunning !== bRunning) return bRunning - aRunning;
    const timeDiff = timestampMs(b.startedAt) - timestampMs(a.startedAt);
    if (timeDiff !== 0) return timeDiff;
    return a.id.localeCompare(b.id);
  });
}

export function sortChildSubagents(
  items: readonly SubagentSummary[],
): SubagentSummary[] {
  const rank = (s: SubagentStatus): number => {
    if (s === "running") return 0;
    if (s === "failed") return 1;
    if (s === "completed") return 2;
    return 3;
  };
  return [...items].sort((a, b) => {
    const r = rank(a.status) - rank(b.status);
    if (r !== 0) return r;
    const timeDiff = timestampMs(b.startedAt) - timestampMs(a.startedAt);
    if (timeDiff !== 0) return timeDiff;
    return a.id.localeCompare(b.id);
  });
}

export function capList<T>(
  items: readonly T[],
  max: number,
  keepTail = false,
): { items: T[]; truncated: boolean } {
  if (items.length <= max) {
    return { items: [...items], truncated: false };
  }
  return {
    items: keepTail ? items.slice(items.length - max) : items.slice(0, max),
    truncated: true,
  };
}
