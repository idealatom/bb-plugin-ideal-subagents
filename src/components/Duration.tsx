import type { SubagentSummary } from "../types.js";
import { formatDuration } from "./format.js";
import { useNow } from "./useSubagents.js";

/** How long an agent ran, counting on while it does. */
export function Duration({ of: agent }: { of: SubagentSummary }) {
  useNow(agent.status === "running" ? 1_000 : null);
  return formatDuration(agent.durationMs, agent.startedAt, agent.status);
}
