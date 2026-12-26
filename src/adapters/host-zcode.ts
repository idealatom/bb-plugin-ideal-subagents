import {
  closeSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  LIMITS,
  capList,
  sortChildSubagents,
  sortSubagents,
  truncateChars,
  type SubagentDetail,
  type SubagentStatus,
  type SubagentSummary,
} from "../types.js";
import {
  Clipper,
  asCount,
  asRecord,
  asString,
  elapsedMs,
  emptyList,
  isConfinedPath,
  parseRecord,
  statusFromFileAge,
  toIso,
  type HostListResult,
} from "./shared.js";

export interface ZcodeAdapterOptions {
  homes?: string[];
  parentThreadActive?: boolean;
}

const SAFE_THREAD_ID_RE = /^[a-zA-Z0-9_-]{3,128}$/u;
const SAFE_AGENT_SUFFIX_RE = /^[a-zA-Z0-9_-]{1,128}$/u;
const OUTPUT_READ_BUFFER_BYTES = LIMITS.maxPromptOrOutputBytes + 1024;

function zcodeHomes(): string[] {
  const configured = process.env["ZCODE_HOME"]?.trim();
  return [
    ...(configured ? [resolve(configured)] : []),
    join(homedir(), ".zcode"),
  ];
}

function isExistingDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** The thread's agents folder, or where it will appear while there is none. */
function findZcodeAgentsDir(
  homes: readonly string[],
  providerThreadId: string,
): { agentsDir: string | null; parentDirs: string[] } {
  const parentDirs: string[] = [];
  if (!SAFE_THREAD_ID_RE.test(providerThreadId)) {
    return { agentsDir: null, parentDirs };
  }
  for (const home of homes) {
    const parentDir = join(home, "cli", "agents");
    const agentsDir = join(parentDir, providerThreadId);
    if (isConfinedPath(home, agentsDir) && isExistingDir(agentsDir)) {
      return { agentsDir, parentDirs: [] };
    }
    if (isConfinedPath(home, parentDir) && isExistingDir(parentDir)) {
      parentDirs.push(parentDir);
    }
  }
  return { agentsDir: null, parentDirs };
}

function normalizeAgentId(raw: unknown, fallbackSuffix: string): string {
  const candidate = asString(raw)?.trim();
  if (candidate) {
    const bare = candidate.startsWith("agent_")
      ? candidate.slice("agent_".length)
      : candidate;
    if (SAFE_AGENT_SUFFIX_RE.test(bare)) {
      return candidate;
    }
  }
  return `agent_${fallbackSuffix}`;
}

function resolveAgentKey<T>(
  map: ReadonlyMap<string, T>,
  rawId: string,
): string | null {
  const trimmed = rawId.trim();
  if (!trimmed) return null;
  if (map.has(trimmed)) return trimmed;
  const bare = trimmed.startsWith("agent_")
    ? trimmed.slice("agent_".length)
    : trimmed;
  if (!SAFE_AGENT_SUFFIX_RE.test(bare)) return null;
  if (map.has(`agent_${bare}`)) return `agent_${bare}`;
  if (map.has(bare)) return bare;
  return null;
}

function mapZcodeStatus(raw: unknown): SubagentStatus {
  const lower = typeof raw === "string" ? raw.toLowerCase() : "";
  if (lower === "running" || lower === "parked" || lower === "queued") {
    return "running";
  }
  if (lower === "completed" || lower === "done" || lower === "succeeded") {
    return "completed";
  }
  if (
    lower === "failed" ||
    lower === "error" ||
    lower === "cancelled" ||
    lower === "canceled"
  ) {
    return "failed";
  }
  return "unknown";
}

function readBoundedPrefix(
  filePath: string,
  maxReadBytes: number,
): { text: string; exceededFile: boolean } | null {
  let fd: number | null = null;
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size === 0) return null;
    const toRead = Math.min(st.size, maxReadBytes);
    const buf = Buffer.allocUnsafe(toRead);
    fd = openSync(filePath, "r");
    let offset = 0;
    while (offset < toRead) {
      const n = readSync(fd, buf, offset, toRead - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    const text = buf.subarray(0, offset).toString("utf8");
    return { text, exceededFile: st.size > offset };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

function readAgentOutput(
  metaDir: string,
  meta: Record<string, unknown>,
): { text: string; exceededFile: boolean } | null {
  const candidates = [
    asString(meta.outputFile),
    asString(meta.taskOutputFile),
    join(metaDir, "output.txt"),
    join(metaDir, "task.output"),
  ];
  for (const rawCandidate of candidates) {
    if (!rawCandidate) continue;
    const c = isAbsolute(rawCandidate)
      ? rawCandidate
      : join(metaDir, rawCandidate);
    if (!isConfinedPath(metaDir, c)) continue;
    const res = readBoundedPrefix(c, OUTPUT_READ_BUFFER_BYTES);
    if (res && res.text.trim() !== "") return res;
  }
  return null;
}

interface ParsedZcodeAgent {
  detail: SubagentDetail;
  dirSuffix: string;
  agentDir: string;
  meta: Record<string, unknown>;
  parentSessionId: string | null;
}

function parseZcodeAgentDir(
  agentsDir: string,
  agentDir: string,
  parentThreadActive: boolean,
): ParsedZcodeAgent | null {
  const dirName = basename(agentDir);
  const id = dirName.startsWith("agent_")
    ? dirName.slice("agent_".length)
    : dirName;
  if (!SAFE_AGENT_SUFFIX_RE.test(id)) return null;
  if (!isConfinedPath(agentsDir, agentDir)) return null;

  const metaPath = join(agentDir, "metadata.json");
  if (!isConfinedPath(agentDir, metaPath)) return null;

  let metaJson: string;
  try {
    metaJson = readFileSync(metaPath, "utf8");
  } catch {
    return null;
  }
  const meta = parseRecord(metaJson);
  if (!meta) return null;

  const agentId = normalizeAgentId(meta.agentId, id);
  const clip = new Clipper();
  const promptRaw = asString(meta.prompt);
  const prompt =
    promptRaw && clip.text(promptRaw, LIMITS.maxPromptOrOutputBytes);

  const profile = asRecord(meta.profileSnapshot);
  const subagentType = asString(profile?.name) ?? asString(meta.profileId);
  const rawTitle =
    asString(meta.description) ??
    (prompt
      ? truncateChars(
          prompt
            .split(/\r?\n/u)
            .map((l) => l.trim())
            .find(Boolean) ?? agentId,
          80,
        )
      : agentId);
  const title = truncateChars(rawTitle, LIMITS.maxTitleChars);

  let status = mapZcodeStatus(meta.status);
  if (status === "running" && !parentThreadActive) {
    status = statusFromFileAge(metaPath);
  }

  const startedAt = toIso(meta.createdAt);
  const finishedAt =
    status === "completed" || status === "failed"
      ? (toIso(meta.completedAt) ?? toIso(meta.updatedAt))
      : null;

  const durationMs =
    asCount(meta.totalDurationMs) ?? elapsedMs(startedAt, finishedAt);

  const usage = asRecord(meta.usage);
  const input = asCount(usage?.inputTokens);
  const output = asCount(usage?.outputTokens);
  const cacheRead = asCount(usage?.cacheReadTokens);
  const tokens =
    input === null && output === null && cacheRead === null
      ? null
      : { input, output, cacheRead };

  const latestActivity =
    status === "completed"
      ? "Completed"
      : status === "failed"
        ? "Failed"
        : status === "unknown"
          ? null
          : typeof meta.status === "string" &&
              meta.status.toLowerCase() === "parked"
            ? "Waiting on background work…"
            : "Running…";

  const summary: SubagentSummary = {
    id: agentId,
    parentId: null,
    source: "zcode",
    kind: "subagent",
    title,
    subagentType,
    model: null,
    status,
    startedAt,
    finishedAt,
    durationMs,
    stepCount: 0,
    toolCallCount: asCount(meta.totalToolUseCount) ?? 0,
    childCount: 0,
    runningChildCount: 0,
    latestActivity,
    tokens,
  };

  return {
    detail: {
      summary,
      prompt,
      finalOutput: null,
      steps: [],
      children: [],
      truncated: clip.truncated,
    },
    dirSuffix: id,
    agentDir,
    meta,
    parentSessionId: asString(meta.parentSessionId),
  };
}

function loadZcodeAgents(
  agentsDir: string,
  parentThreadActive: boolean,
): Map<string, ParsedZcodeAgent> {
  let entries: string[];
  try {
    entries = readdirSync(agentsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith("agent_"))
      .map((e) => e.name)
      .sort();
  } catch {
    return new Map();
  }

  const parsedMap = new Map<string, ParsedZcodeAgent>();
  for (const name of entries) {
    const parsed = parseZcodeAgentDir(
      agentsDir,
      join(agentsDir, name),
      parentThreadActive,
    );
    if (!parsed) continue;
    let id = parsed.detail.summary.id;
    if (parsedMap.has(id)) {
      const fallbackId = `agent_${parsed.dirSuffix}`;
      if (parsedMap.has(fallbackId)) continue;
      id = fallbackId;
      parsed.detail.summary.id = id;
    }
    parsedMap.set(id, parsed);
  }

  // First pass: resolve raw parent links for nested subagents ("sess_subagent_<parentAgentId>")
  const rawParentByChild = new Map<string, string>();
  for (const [childId, parsed] of parsedMap) {
    const parentSession = parsed.parentSessionId;
    if (!parentSession || !parentSession.startsWith("sess_subagent_")) continue;
    const rawParentId = parentSession.slice("sess_subagent_".length);
    const resolvedParentId = resolveAgentKey(parsedMap, rawParentId);
    if (!resolvedParentId || resolvedParentId === childId) continue;
    rawParentByChild.set(childId, resolvedParentId);
  }

  // Second pass: break cycles (length >= 2) and enforce LIMITS.maxNestingDepth
  const childrenByParent = new Map<string, SubagentSummary[]>();
  const excludedTooDeep = new Set<string>();

  for (const childId of parsedMap.keys()) {
    const directParent = rawParentByChild.get(childId);
    if (!directParent) continue;

    // Walk up the ancestor chain to detect cycles and compute nesting depth
    const visited = new Set<string>([childId]);
    let curr: string | undefined = directParent;
    let depth = 0;
    let hasCycle = false;

    while (curr !== undefined) {
      if (visited.has(curr)) {
        hasCycle = true;
        break;
      }
      visited.add(curr);
      depth += 1;
      curr = rawParentByChild.get(curr);
    }

    if (hasCycle) {
      // Break the cycle cleanly: keep this node as a top-level entry instead of hiding the whole cycle
      rawParentByChild.delete(childId);
      continue;
    }

    if (depth > LIMITS.maxNestingDepth) {
      excludedTooDeep.add(childId);
      continue;
    }

    const childParsed = parsedMap.get(childId)!;
    childParsed.detail.summary.parentId = directParent;
    const list = childrenByParent.get(directParent) ?? [];
    list.push(childParsed.detail.summary);
    childrenByParent.set(directParent, list);
  }

  for (const id of excludedTooDeep) {
    parsedMap.delete(id);
  }

  for (const [parentId, children] of childrenByParent) {
    const parentParsed = parsedMap.get(parentId);
    if (!parentParsed) continue;
    parentParsed.detail.summary.childCount = children.length;
    parentParsed.detail.summary.runningChildCount = children.filter(
      (c) => c.status === "running",
    ).length;
    const sortedChildren = sortChildSubagents(children);
    const cappedChildren = capList(sortedChildren, LIMITS.maxChildren);
    parentParsed.detail.children = cappedChildren.items;
    if (cappedChildren.truncated) parentParsed.detail.truncated = true;
  }

  return parsedMap;
}

export async function listZcodeSubagents(
  providerThreadId: string,
  { homes = zcodeHomes(), parentThreadActive = false }: ZcodeAdapterOptions = {},
): Promise<HostListResult> {
  const { agentsDir, parentDirs } = findZcodeAgentsDir(homes, providerThreadId);
  if (!agentsDir) return emptyList(parentDirs);

  const agents = loadZcodeAgents(agentsDir, parentThreadActive);
  const topLevel = Array.from(agents.values())
    .map((agent) => agent.detail.summary)
    .filter((summary) => summary.parentId === null);
  const capped = capList(sortSubagents(topLevel), LIMITS.maxTopLevel);
  return {
    summaries: capped.items,
    truncated: capped.truncated,
    watchPaths: [agentsDir],
    warning: null,
  };
}

export async function getZcodeSubagentDetail(
  providerThreadId: string,
  subagentId: string,
  { homes = zcodeHomes(), parentThreadActive = false }: ZcodeAdapterOptions = {},
): Promise<SubagentDetail | null> {
  const bareId = subagentId.startsWith("agent_")
    ? subagentId.slice("agent_".length)
    : subagentId;
  if (!SAFE_AGENT_SUFFIX_RE.test(bareId)) return null;

  const { agentsDir } = findZcodeAgentsDir(homes, providerThreadId);
  if (!agentsDir) return null;

  const parsedMap = loadZcodeAgents(agentsDir, parentThreadActive);
  const key = resolveAgentKey(parsedMap, subagentId);
  if (!key) return null;

  const target = parsedMap.get(key)!;
  const outputRes = readAgentOutput(target.agentDir, target.meta);
  if (outputRes) {
    const clip = new Clipper();
    target.detail.finalOutput = clip.text(
      outputRes.text,
      LIMITS.maxPromptOrOutputBytes,
    );
    target.detail.truncated ||= clip.truncated || outputRes.exceededFile;
  }

  return target.detail;
}
