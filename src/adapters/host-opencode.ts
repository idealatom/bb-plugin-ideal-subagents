import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  LIMITS,
  capList,
  sortChildSubagents,
  sortSubagents,
  truncateChars,
  type SubagentDetail,
  type SubagentStatus,
  type SubagentStep,
  type SubagentSummary,
  type SubagentToolCallStatus,
} from "../types.js";
import {
  Clipper,
  asCount,
  asNumber,
  asRecord,
  asString,
  elapsedMs,
  emptyList,
  parseRecord,
  toIso,
  type HostDetailResult,
  type HostListResult,
} from "./shared.js";

interface OpenCodeAdapterOptions {
  dbPath?: string;
}

function findDatabase(): string | null {
  const {
    XDG_DATA_HOME: xdg,
    LOCALAPPDATA: localAppData,
    APPDATA: appData,
  } = process.env;
  const dataDirs = [
    xdg,
    join(homedir(), ".local", "share"),
    join(homedir(), "Library", "Application Support"),
    localAppData,
    appData,
  ];
  for (const dir of dataDirs) {
    const path = dir?.trim() && join(dir.trim(), "opencode", "opencode.db");
    if (path && existsSync(path)) return path;
  }
  return null;
}

interface SessionStore {
  db: DatabaseSync;
  sessionTable: string;
  sessionCols: Set<string>;
  partTable: string;
  partCols: Set<string>;
}

/** OpenCode renamed its tables once and adds columns between versions. */
function openStore(db: DatabaseSync): SessionStore | null {
  const columnsOf = (table: string) =>
    new Set(
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((column) => String(column.name)),
    );
  for (const [sessionTable, partTable] of [
    ["session_v2", "session_part"],
    ["session", "part"],
  ] as const) {
    const sessionCols = columnsOf(sessionTable);
    const partCols = columnsOf(partTable);
    if (
      sessionCols.has("id") &&
      sessionCols.has("parent_id") &&
      partCols.has("session_id") &&
      partCols.has("data")
    ) {
      return { db, sessionTable, sessionCols, partTable, partCols };
    }
  }
  return null;
}

/** Runs `read` on the database, or says why it could not be read. */
function readStore<T>(
  dbPath: string,
  read: (store: SessionStore) => T,
): { value: T | null; warning: string | null } {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 1000;");
    const store = openStore(db);
    return { value: store && read(store), warning: null };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { value: null, warning: `Could not read OpenCode database: ${reason}` };
  } finally {
    db?.close();
  }
}

/** Older versions store seconds, newer ones milliseconds. */
function readTime(value: unknown): string | null {
  const time = asNumber(value);
  if (time === null || time <= 0) return null;
  return toIso(time < 1e11 ? time * 1000 : time);
}

const SESSION_COLUMNS = [
  "id",
  "parent_id",
  "title",
  "agent",
  "model",
  "tokens_input",
  "tokens_output",
  "tokens_cache_read",
  "time_created",
  "time_updated",
  "time_busy",
  "time_idle",
] as const;

type SessionRow = Partial<Record<(typeof SESSION_COLUMNS)[number], unknown>> & {
  id: string;
};

function selectSessions(
  { db, sessionTable, sessionCols }: SessionStore,
  where: "id" | "parent_id",
  value: string,
): SessionRow[] {
  const columns = SESSION_COLUMNS.filter((name) => sessionCols.has(name));
  const order = sessionCols.has("time_created")
    ? "ORDER BY time_created DESC"
    : "";
  return db
    .prepare(
      `SELECT ${columns.join(", ")} FROM ${sessionTable} WHERE ${where} = ? ${order}`,
    )
    .all(value) as SessionRow[];
}

function countParts(
  { db, partTable, partCols }: SessionStore,
  sessionId: string,
): { stepCount: number; toolCallCount: number } {
  const steps = partCols.has("message_id")
    ? "COUNT(DISTINCT message_id)"
    : "COUNT(*)";
  const type = partCols.has("type") ? "type" : "json_extract(data, '$.type')";
  const row = db
    .prepare(
      `SELECT ${steps} AS steps, COUNT(CASE WHEN ${type} = 'tool' THEN 1 END) AS tools FROM ${partTable} WHERE session_id = ? AND json_valid(data)`,
    )
    .get(sessionId);
  return {
    stepCount: asCount(row?.steps) ?? 0,
    toolCallCount: asCount(row?.tools) ?? 0,
  };
}

function readModel(raw: unknown): string | null {
  const model = asString(raw);
  const config = model?.startsWith("{") ? parseRecord(model) : null;
  return asString(config?.id) ?? asString(config?.modelID) ?? model;
}

function summarizeToolInput(raw: unknown): string {
  const input = asRecord(raw);
  if (!input) return "";
  const keys = ["path", "filePath", "command", "pattern", "query", "url", "id"];
  const key = keys.find((name) => asString(input[name]) !== null);
  return truncateChars(
    key ? String(input[key]) : JSON.stringify(input),
    LIMITS.maxToolSummaryChars,
  );
}

function readToolStatus(raw: unknown): SubagentToolCallStatus {
  const status = asString(raw)?.toLowerCase();
  if (status === "running" || status === "pending") return "running";
  if (status === "error" || status === "failed") return "failed";
  return "completed";
}

function readSteps(
  { db, partTable, partCols }: SessionStore,
  sessionId: string,
  model: string | null,
  clip: Clipper,
): {
  steps: SubagentStep[];
  finalOutput: string | null;
  latestActivity: string;
} {
  const has = (name: string) => partCols.has(name);
  const columns = [
    "data",
    "message_id",
    "type",
    "call_id",
    "time_created",
    "time_updated",
  ].filter(has);
  const order = ["time_created", "ordinal"].filter(has);
  const rows = db
    .prepare(
      `SELECT ${columns.join(", ")} FROM ${partTable} WHERE session_id = ?` +
        (order.length > 0 ? ` ORDER BY ${order.join(", ")}` : ""),
    )
    .all(sessionId);

  const steps = new Map<string, SubagentStep>();
  let toolCallCount = 0;
  let finalOutput: string | null = null;
  let latestActivity = "Running…";

  for (const row of rows) {
    const part = parseRecord(asString(row.data) ?? "");
    if (!part) continue;
    const messageId = asString(row.message_id) ?? `part-${steps.size + 1}`;
    const step: SubagentStep = steps.get(messageId) ?? {
      index: steps.size + 1,
      turnIndex: 1,
      timestamp: readTime(row.time_created),
      status: "completed",
      model,
      thinking: null,
      text: null,
      toolCalls: [],
    };
    steps.set(messageId, step);

    const type = asString(row.type) ?? asString(part.type);
    const text = asString(part.text);
    if (type === "reasoning" && text) {
      step.thinking = clip.text(
        [step.thinking, text].filter(Boolean).join("\n\n"),
        LIMITS.maxThinkingBytes,
      );
      latestActivity = "Thinking…";
    } else if (type === "text" && text) {
      step.text = clip.text(
        [step.text, text].filter(Boolean).join("\n\n"),
        LIMITS.maxPromptOrOutputBytes,
      );
      finalOutput = step.text;
      latestActivity = "Responding…";
    } else if (type === "tool") {
      toolCallCount += 1;
      const name = asString(part.name) ?? "tool";
      const state = asRecord(part.state);
      const status = readToolStatus(state?.status);
      const summary = summarizeToolInput(state?.input);
      const output =
        asString(state?.output) ??
        asString(state?.error) ??
        (state?.output ? JSON.stringify(state.output) : null);
      step.toolCalls.push({
        id:
          asString(row.call_id) ?? asString(part.id) ?? `tc-${toolCallCount}`,
        name,
        summary,
        status,
        durationMs: elapsedMs(
          readTime(row.time_created),
          readTime(row.time_updated),
        ),
        outputPreview: output && clip.text(output, LIMITS.maxToolOutputBytes),
      });
      if (status === "running") step.status = "running";
      latestActivity = summary ? `${name} ${summary}` : name;
    }
  }
  return { steps: [...steps.values()], finalOutput, latestActivity };
}

function sessionStatus(row: SessionRow): SubagentStatus {
  const busy = asNumber(row.time_busy);
  const idle = asNumber(row.time_idle);
  return busy !== null && (idle === null || busy > idle)
    ? "running"
    : "completed";
}

function selectChildren(
  store: SessionStore,
  sessionId: string,
  depth: number,
  ancestors: readonly string[],
): SessionRow[] {
  if (depth >= LIMITS.maxNestingDepth) return [];
  return selectSessions(store, "parent_id", sessionId).filter(
    ({ id }) => id !== sessionId && !ancestors.includes(id),
  );
}

function summarizeSession(
  store: SessionStore,
  row: SessionRow,
  parentId: string | null,
  children: readonly SessionRow[],
): SubagentSummary {
  const status = sessionStatus(row);
  const startedAt = readTime(row.time_created);
  const finishedAt = status === "completed" ? readTime(row.time_updated) : null;
  const input = asCount(row.tokens_input);
  const output = asCount(row.tokens_output);
  const cacheRead = asCount(row.tokens_cache_read);
  const agent = asString(row.agent);
  return {
    id: row.id,
    parentId,
    source: "opencode",
    kind: "subagent",
    title: truncateChars(
      asString(row.title) ?? agent ?? "OpenCode subagent",
      LIMITS.maxTitleChars,
    ),
    subagentType: agent,
    model: readModel(row.model),
    status,
    startedAt,
    finishedAt,
    durationMs: elapsedMs(startedAt, finishedAt),
    ...countParts(store, row.id),
    childCount: children.length,
    runningChildCount: children.filter(
      (child) => sessionStatus(child) === "running",
    ).length,
    latestActivity: status === "completed" ? "Completed" : "Running…",
    tokens:
      input === null && output === null && cacheRead === null
        ? null
        : { input, output, cacheRead },
  };
}

/** Ids from the session up to the thread, or null if it is not under it. */
function pathToThread(
  store: SessionStore,
  row: SessionRow,
  threadId: string,
): string[] | null {
  const path = [row.id];
  let parentId = asString(row.parent_id);
  while (parentId !== null && path.length <= LIMITS.maxNestingDepth) {
    if (path.includes(parentId)) return null;
    path.push(parentId);
    if (parentId === threadId) return path;
    const [parent] = selectSessions(store, "id", parentId);
    parentId = asString(parent?.parent_id);
  }
  return null;
}

function readDetail(
  store: SessionStore,
  threadId: string,
  subagentId: string,
): SubagentDetail | null {
  const [row] = selectSessions(store, "id", subagentId);
  const path = row && pathToThread(store, row, threadId);
  if (!path) return null;

  const [, parentId, ...rest] = path;
  const depth = path.length - 1;
  const children = selectChildren(store, row.id, depth, path);
  const summary = summarizeSession(
    store,
    row,
    rest.length > 0 ? parentId! : null,
    children,
  );
  const clip = new Clipper();
  const { steps, finalOutput, latestActivity } = readSteps(
    store,
    row.id,
    summary.model,
    clip,
  );
  if (summary.status === "running") {
    summary.latestActivity = truncateChars(
      latestActivity,
      LIMITS.maxActivityChars,
    );
  }
  return {
    summary,
    prompt: null,
    finalOutput,
    steps: clip.list(steps, LIMITS.maxSteps, true),
    children: clip.list(
      sortChildSubagents(
        children.map((child) =>
          summarizeSession(
            store,
            child,
            row.id,
            selectChildren(store, child.id, depth + 1, path),
          ),
        ),
      ),
      LIMITS.maxChildren,
    ),
    truncated: clip.truncated,
  };
}

export async function listOpenCodeSubagents(
  providerThreadId: string,
  { dbPath = findDatabase() ?? undefined }: OpenCodeAdapterOptions = {},
): Promise<HostListResult> {
  if (!dbPath || !existsSync(dbPath)) return emptyList();
  const { value, warning } = readStore(dbPath, (store) =>
    selectChildren(store, providerThreadId, 0, []).map((row) =>
      summarizeSession(
        store,
        row,
        null,
        selectChildren(store, row.id, 1, [providerThreadId]),
      ),
    ),
  );
  const capped = capList(sortSubagents(value ?? []), LIMITS.maxTopLevel);
  return {
    summaries: capped.items,
    truncated: capped.truncated,
    watchPaths: [dirname(dbPath)],
    warning,
  };
}

export async function getOpenCodeSubagentDetail(
  providerThreadId: string,
  subagentId: string,
  { dbPath = findDatabase() ?? undefined }: OpenCodeAdapterOptions = {},
): Promise<HostDetailResult> {
  if (!dbPath || !existsSync(dbPath)) return { detail: null, warning: null };
  const { value, warning } = readStore(dbPath, (store) =>
    readDetail(store, providerThreadId, subagentId),
  );
  return { detail: value, warning };
}
