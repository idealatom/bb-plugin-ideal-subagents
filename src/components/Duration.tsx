import type { SubagentSummary } from "../types.js";
import { formatDuration } from "./format.js";
import { useNow } from "./useSubagents.js";

type Run = Pick<SubagentSummary, "durationMs" | "startedAt" | "status">;

/** How long an agent or one turn of it ran, counting on while it does. */
export function Duration({ of: run }: { of: Run }) {
  useNow(run.status === "running" ? 1_000 : null);
  return formatDuration(run.durationMs, run.startedAt, run.status);
}
