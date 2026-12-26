import { lstatSync, realpathSync, statSync, type Stats } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import {
  capList,
  truncateText,
  type SubagentDetail,
  type SubagentStatus,
  type SubagentSummary,
} from "../types.js";

export interface HostListResult {
  summaries: SubagentSummary[];
  truncated: boolean;
  /** Files and folders whose changes mean the list has to be read again. */
  watchPaths: string[];
  warning: string | null;
}

export interface HostDetailResult {
  detail: SubagentDetail | null;
  warning: string | null;
}

export function emptyList(watchPaths: string[] = []): HostListResult {
  return { summaries: [], truncated: false, watchPaths, warning: null };
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A string with something in it. */
export function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A whole, non-negative number, as the summary's counters need. */
export function asCount(value: unknown): number | null {
  const number = asNumber(value);
  return number === null ? null : Math.max(0, Math.round(number));
}

export function parseRecord(json: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(json));
  } catch {
    return null;
  }
}

/** Records of a JSON Lines file; a line still being written is left out. */
export function parseRecords(jsonl: string): Record<string, unknown>[] {
  return jsonl
    .split(/\r?\n/u)
    .map(parseRecord)
    .filter((record) => record !== null);
}

export function toIso(value: unknown): string | null {
  const ms =
    typeof value === "string" && value.trim() !== ""
      ? Date.parse(value)
      : asNumber(value);
  if (ms === null) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function elapsedMs(
  startedAt: string | null,
  finishedAt: string | null,
): number | null {
  if (startedAt === null || finishedAt === null) return null;
  const ms = Date.parse(finishedAt) - Date.parse(startedAt);
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : null;
}

/** Cuts content to its limits and remembers whether anything was cut. */
export class Clipper {
  truncated = false;

  text(text: string, maxBytes: number): string {
    const result = truncateText(text, maxBytes);
    this.truncated ||= result.truncated;
    return result.value;
  }

  list<T>(items: readonly T[], max: number, keepTail = false): T[] {
    const result = capList(items, max, keepTail);
    this.truncated ||= result.truncated;
    return result.items;
  }
}

/** What is at the path; null when that is nothing, or nothing we may see. */
export function statOf(path: string): Stats | null {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

/**
 * Whether `candidate` lies strictly beneath `root` once both have their
 * symlinks resolved, so a link cannot lead a read out of the provider's folder.
 * With `mayBeMissing`, the nearest folder that exists decides for a file that
 * is not there yet.
 */
export function isConfinedPath(
  root: string,
  candidate: string,
  { mayBeMissing = false } = {},
): boolean {
  const target = resolve(candidate);
  // A link that leads nowhere is there all the same, and fails to resolve.
  const isMissing = (path: string) =>
    lstatSync(path, { throwIfNoEntry: false }) === undefined;
  let existing = target;
  try {
    while (
      mayBeMissing &&
      isMissing(existing) &&
      dirname(existing) !== existing
    ) {
      existing = dirname(existing);
    }
    const path = relative(realpathSync(root), realpathSync(existing));
    if (path === "") return existing !== target;
    return !/^\.\.([\\/]|$)/u.test(path) && !isAbsolute(path);
  } catch {
    return false;
  }
}

const QUIET_AFTER_MS = 120_000;

/**
 * Status of a run that reported no end though its thread is idle: it runs on
 * while its file grows, and once that is quiet nobody knows how it went.
 */
export function statusOfUnfinished(filePath: string): SubagentStatus {
  const file = statOf(filePath);
  return file && Date.now() - file.mtimeMs < QUIET_AFTER_MS
    ? "running"
    : "unknown";
}
