import { LIMITS, truncateChars, type SubagentStatus } from "../types.js";
import { asRecord, asString, parseRecord } from "./shared.js";

/** A thread item as it comes in an event; providers fill it differently. */
export type EventItem = Record<string, unknown>;

const STATUS_BY_WORD: Record<string, SubagentStatus> = {
  pending: "running",
  running: "running",
  in_progress: "running",
  inprogress: "running",
  started: "running",
  queued: "running",
  completed: "completed",
  done: "completed",
  succeeded: "completed",
  skipped: "completed",
  failed: "failed",
  error: "failed",
  cancelled: "failed",
  canceled: "failed",
  aborted: "failed",
  interrupted: "failed",
  killed: "failed",
  stopped: "failed",
};

export function readStatus(raw: unknown): SubagentStatus {
  return typeof raw === "string"
    ? (STATUS_BY_WORD[raw.toLowerCase()] ?? "unknown")
    : "unknown";
}

function firstString(
  record: Record<string, unknown> | null,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const value = asString(record?.[key]);
    if (value !== null) return value;
  }
  return null;
}

export function readToolArguments(
  item: EventItem,
): Record<string, unknown> | null {
  for (const raw of [item.arguments, item.input]) {
    const args = typeof raw === "string" ? parseRecord(raw) : asRecord(raw);
    if (args) return args;
  }
  return null;
}

function describeTool(item: EventItem): string | null {
  switch (item.type) {
    case "commandExecution":
      return firstString(item, ["command", "cmd"]);
    case "webFetch":
      return asString(item.url);
    case "webSearch":
    case "search": {
      const queries = Array.isArray(item.queries)
        ? item.queries.filter((query) => asString(query) !== null).join(", ")
        : null;
      return asString(item.query) ?? asString(queries) ?? asString(item.pattern);
    }
    case "fileRead":
    case "fileChange": {
      const [change] = Array.isArray(item.changes) ? item.changes : [];
      return (
        firstString(item, ["path", "filePath"]) ??
        asString(asRecord(change)?.path)
      );
    }
  }
  const args = readToolArguments(item);
  if (!args) return asString(asRecord(item.presentation)?.title);
  return (
    firstString(args, [
      "path",
      "Path",
      "file_path",
      "url",
      "command",
      "query",
      "CommandLine",
    ]) ?? JSON.stringify(args)
  );
}

/** One line on what a tool call works on: its command, path, query or URL. */
export function summarizeTool(item: EventItem): string {
  return truncateChars(describeTool(item) ?? "", LIMITS.maxToolSummaryChars);
}

function collectTexts(value: unknown): string[] {
  const parts = Array.isArray(value) ? value : [value];
  return parts
    .map((part) => asString(part) ?? asString(asRecord(part)?.text))
    .filter((text) => text !== null)
    .map((text) => text.trim());
}

export function readReasoning(item: EventItem): string | null {
  const content = collectTexts(item.content);
  const texts = [
    ...collectTexts(item.summary),
    ...(content.length > 0 ? content : collectTexts(item.text)),
  ];
  return texts.length > 0 ? texts.join("\n\n") : null;
}

export function readToolOutput(item: EventItem): string | null {
  for (const value of [
    item.aggregatedOutput,
    item.resultText,
    item.output,
    item.result,
    item.error,
    item.summary,
  ]) {
    if (asString(value) !== null) return value as string;
    if (typeof value === "object" && value !== null) {
      const json = JSON.stringify(value);
      if (json !== "{}") return json;
    }
  }
  return null;
}
