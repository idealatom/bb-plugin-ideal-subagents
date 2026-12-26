import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  LIMITS,
  capList,
  sortSubagents,
  truncateChars,
  type SubagentDetail,
  type SubagentStep,
  type SubagentToolCall,
} from "../types.js";
import {
  Clipper,
  asRecord,
  asString,
  elapsedMs,
  emptyList,
  isConfinedPath,
  parseRecords,
  statusFromFileAge,
  type HostListResult,
} from "./shared.js";

export interface KimiAdapterOptions {
  homes?: string[];
  parentThreadActive?: boolean;
}

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{3,128}$/u;

function kimiHomes(): string[] {
  const configured = process.env["KIMI_CODE_HOME"]?.trim();
  return [
    ...(configured ? [resolve(configured)] : []),
    join(homedir(), ".kimi-code"),
    join(homedir(), ".kimi"),
  ];
}

function listDir(home: string, dir: string): string[] {
  if (!isConfinedPath(home, dir)) return [];
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Sessions lie under `sessions/`, directly or one workspace folder deeper. */
function findSession(
  homes: readonly string[],
  providerThreadId: string,
): { home: string; dir: string } | null {
  if (!SAFE_ID_RE.test(providerThreadId)) return null;
  const names = [providerThreadId, providerThreadId.replace(/^session_/u, "")];
  for (const home of homes) {
    const root = join(home, "sessions");
    for (const entry of listDir(home, root)) {
      const candidates = names.includes(entry)
        ? [join(root, entry)]
        : listDir(home, join(root, entry))
            .filter((name) => names.includes(name))
            .map((name) => join(root, entry, name));
      const dir = candidates.find((path) => isConfinedPath(home, path));
      if (dir) return { home, dir };
    }
  }
  return null;
}

function readToolCalls(raw: unknown, stepIndex: number): SubagentToolCall[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown, position) => {
    const call = asRecord(entry);
    if (!call) return [];
    const args = asRecord(call.arguments);
    const target =
      asString(args?.path) ?? asString(args?.command) ?? JSON.stringify(args);
    return [
      {
        id: asString(call.id) ?? `kimi-tc-${stepIndex}-${position}`,
        name: asString(call.name) ?? "tool",
        summary: args ? truncateChars(target, LIMITS.maxToolSummaryChars) : "",
        status: "completed" as const,
        durationMs: null,
        outputPreview: null,
      },
    ];
  });
}

function readSubagent(
  home: string,
  filePath: string,
  parentThreadActive: boolean,
): SubagentDetail | null {
  const id = basename(filePath, ".jsonl");
  if (!SAFE_ID_RE.test(id) || !isConfinedPath(home, filePath)) return null;
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch {
    return null;
  }

  const clip = new Clipper();
  const steps: SubagentStep[] = [];
  let prompt: string | null = null;
  let finalOutput: string | null = null;
  let model: string | null = null;
  let startedAt: string | null = null;
  let lastAt: string | null = null;
  let latestActivity = "Running…";

  for (const record of parseRecords(content)) {
    const at = asString(record.timestamp) ?? asString(record.created_at);
    startedAt ??= at;
    lastAt = at ?? lastAt;
    model = asString(record.model) ?? model;
    const role = asString(record.role)?.toLowerCase();
    const message = asString(record.content);

    if (role === "user" && prompt === null) {
      prompt = message && clip.text(message, LIMITS.maxPromptOrOutputBytes);
      continue;
    }
    const thoughts = asString(record.reasoning) ?? asString(record.thinking);
    if (role !== "assistant" && !thoughts && !record.tool_calls) continue;

    const text = message && clip.text(message, LIMITS.maxPromptOrOutputBytes);
    const toolCalls = readToolCalls(record.tool_calls, steps.length);
    const lastCall = toolCalls.at(-1);
    if (thoughts) latestActivity = "Thinking…";
    if (text) {
      finalOutput = text;
      latestActivity = "Responding…";
    }
    if (lastCall) latestActivity = `${lastCall.name} ${lastCall.summary}`.trim();
    steps.push({
      index: steps.length + 1,
      turnIndex: 1,
      timestamp: at,
      status: "completed",
      model,
      thinking: thoughts && clip.text(thoughts, LIMITS.maxThinkingBytes),
      text,
      toolCalls,
    });
  }

  const status = finalOutput
    ? "completed"
    : parentThreadActive
      ? "running"
      : statusFromFileAge(filePath);
  const finishedAt = status === "completed" ? lastAt : null;

  return {
    summary: {
      id,
      parentId: null,
      source: "kimi-code",
      kind: "subagent",
      title: truncateChars(prompt?.split(/\r?\n/u)[0] ?? id, 80),
      subagentType: null,
      model,
      status,
      startedAt,
      finishedAt,
      durationMs: elapsedMs(startedAt, finishedAt),
      stepCount: steps.length,
      toolCallCount: steps.reduce((sum, step) => sum + step.toolCalls.length, 0),
      childCount: 0,
      runningChildCount: 0,
      latestActivity:
        status === "completed"
          ? "Completed"
          : truncateChars(latestActivity, LIMITS.maxActivityChars),
      tokens: null,
    },
    prompt,
    finalOutput,
    steps: clip.list(steps, LIMITS.maxSteps, true),
    children: [],
    truncated: clip.truncated,
  };
}

export async function listKimiSubagents(
  providerThreadId: string,
  { homes = kimiHomes(), parentThreadActive = false }: KimiAdapterOptions = {},
): Promise<HostListResult> {
  const session = findSession(homes, providerThreadId);
  if (!session) return emptyList();
  const dir = join(session.dir, "subagents");
  if (!isConfinedPath(session.home, dir)) return emptyList([session.dir]);

  const summaries = listDir(session.home, dir)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) =>
      readSubagent(session.home, join(dir, name), parentThreadActive),
    )
    .flatMap((detail) => (detail ? [detail.summary] : []));
  const capped = capList(sortSubagents(summaries), LIMITS.maxTopLevel);
  return {
    summaries: capped.items,
    truncated: capped.truncated,
    watchPaths: [dir],
    warning: null,
  };
}

export async function getKimiSubagentDetail(
  providerThreadId: string,
  subagentId: string,
  { homes = kimiHomes(), parentThreadActive = false }: KimiAdapterOptions = {},
): Promise<SubagentDetail | null> {
  const session = findSession(homes, providerThreadId);
  if (!session || !SAFE_ID_RE.test(subagentId)) return null;
  return readSubagent(
    session.home,
    join(session.dir, "subagents", `${subagentId}.jsonl`),
    parentThreadActive,
  );
}
