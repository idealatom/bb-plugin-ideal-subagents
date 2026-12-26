import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { LIMITS, truncateChars } from "../types.js";
import { asString } from "./shared.js";

type ThreadEventsApi = BbPluginApi["sdk"]["threads"]["events"];

/** A stored thread event as bb types it. */
export type ThreadEvent = Awaited<ReturnType<ThreadEventsApi["list"]>>[number];
export type EventItem = Extract<
  ThreadEvent,
  { type: "item/started" }
>["data"]["item"];
export type ItemOf<Type extends EventItem["type"]> = Extract<
  EventItem,
  { type: Type }
>;
type BackgroundTask = ItemOf<"backgroundTask">;
export type WorkflowWorker = NonNullable<
  BackgroundTask["workflow"]
>["agents"][number];

/** How far along bb's items, tasks and workflow workers say they are. */
export const STATUS: Record<
  | ItemOf<"delegation">["status"]
  | BackgroundTask["taskStatus"]
  | WorkflowWorker["state"],
  "running" | "completed" | "failed"
> = {
  pending: "running",
  queued: "running",
  running: "running",
  paused: "running",
  completed: "completed",
  done: "completed",
  skipped: "completed",
  failed: "failed",
  interrupted: "failed",
  killed: "failed",
  stopped: "failed",
};

/** What a provider's own tool works on, by the names tools give it. */
function describeArguments(args: Record<string, unknown>): string {
  const names = [
    "path",
    "Path",
    "file_path",
    "url",
    "command",
    "query",
    "CommandLine",
  ];
  const name = names.find((key) => asString(args[key]) !== null);
  return name ? String(args[name]) : JSON.stringify(args);
}

function describeTool(item: EventItem): string | undefined {
  switch (item.type) {
    case "commandExecution":
      return item.command;
    case "webFetch":
      return item.url;
    case "webSearch":
      return item.queries.join(", ");
    case "search":
      return item.query;
    case "fileRead":
      return item.path;
    case "fileChange":
      return item.changes[0]?.path;
    case "toolCall":
      if (item.arguments) return describeArguments(item.arguments);
  }
  return item.type === "userMessage" ? undefined : item.presentation?.title;
}

/** One line on what a tool call works on: its command, path, query or URL. */
export function summarizeTool(item: EventItem): string {
  return truncateChars(describeTool(item) ?? "", LIMITS.maxToolSummaryChars);
}

export function readReasoning(item: ItemOf<"reasoning">): string {
  return [...item.summary, ...item.content]
    .map((text) => text.trim())
    .filter(Boolean)
    .join("\n\n");
}

function printResult(result: unknown): string | null {
  if (typeof result !== "object" || result === null) return asString(result);
  const json = JSON.stringify(result);
  return json === "{}" ? null : json;
}

export function readToolOutput(item: EventItem): string | null {
  switch (item.type) {
    case "commandExecution":
      return asString(item.aggregatedOutput);
    case "webFetch":
    case "webSearch":
      return asString(item.resultText);
    case "toolCall":
    case "imageGeneration":
      return printResult(item.result) ?? asString(item.error);
    case "fileChange":
      return asString(item.error);
    default:
      return null;
  }
}
