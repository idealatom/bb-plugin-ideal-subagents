import type { JsonValue } from "@get-bb/plugin-sdk/app";
import type {
  SubagentDetail,
  SubagentStatus,
  SubagentTokens,
  SubagentTurn,
} from "../types.js";

export interface SubagentTabTarget {
  [key: string]: JsonValue;
  subagentId: string;
}

export function validateSubagentTabTarget(
  value: JsonValue,
): value is SubagentTabTarget {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).subagentId === "string" &&
    ((value as Record<string, unknown>).subagentId as string).length > 0
  );
}

export const SUBAGENTS_TAB_REF = {
  id: "subagents",
  context: { kind: "thread" as const },
  availability: "fixed" as const,
};

interface TaskPromptTabParams {
  [key: string]: JsonValue;
  subagentId: string;
  title: string;
  section: "prompt" | "output";
  turn: number;
}

export function parseTaskPromptTabParams(
  value: JsonValue | null,
): TaskPromptTabParams | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.subagentId !== "string" || obj.subagentId.length === 0) {
    return null;
  }
  return {
    subagentId: obj.subagentId,
    title: typeof obj.title === "string" ? obj.title : "",
    section: obj.section === "output" ? "output" : "prompt",
    turn: typeof obj.turn === "number" ? obj.turn : 1,
  };
}

export const TASK_PROMPT_TAB_REF = {
  id: "task-prompt",
  context: { kind: "thread" as const },
  availability: "action" as const,
};

/** Only the latest turn of an agent at work still runs. */
export function isTurnRunning(
  { summary, turns }: SubagentDetail,
  { index }: SubagentTurn,
): boolean {
  return summary.status === "running" && index === turns.length;
}

export function formatDuration(
  durationMs: number | null,
  startedAt?: string | null,
  status?: SubagentStatus,
): string | null {
  let ms = durationMs;
  // Progress reports lag behind a live agent, so its clock runs from the start.
  if (status === "running" && startedAt) {
    const start = Date.parse(startedAt);
    if (Number.isFinite(start)) {
      ms = Math.max(0, Date.now() - start);
    }
  }
  if (ms === null || !Number.isFinite(ms)) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

export function formatTimeAgo(date: Date, now: number): string {
  const minutes = Math.floor((now - date.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function formatCount(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function formatCompactCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

export function totalTokens(tokens: SubagentTokens | null): number {
  return tokens?.total ?? (tokens?.input ?? 0) + (tokens?.output ?? 0);
}

export function formatStatusLabel(status: SubagentStatus): string {
  switch (status) {
    case "running":
      return "Running";
    case "completed":
      return "Done";
    case "failed":
      return "Failed";
    case "unknown":
      return "Unknown";
  }
}
