import { useEffect, useMemo, useState } from "react";
import {
  experimental_useRpcQuery,
  type ExperimentalRpcQueryState,
} from "@get-bb/plugin-sdk/app";
import type { z } from "zod";
import { serverRpcContract } from "../../contract.js";
import {
  subagentDetailResultSchema,
  subagentsListResultSchema,
  type SubagentDetailResult,
  type SubagentsListResult,
} from "../types.js";

/** The host watches a thread's files for 90 seconds after a read (host.ts). */
const LIST_READ_INTERVAL_MS = 60_000;

/**
 * Both reads go through bb's shared query cache: every surface shows the last
 * known data as soon as it mounts, and the server's `subagents:<thread>` tag
 * refreshes them all at once.
 */
interface SubagentReadState<T> {
  data: T | null;
  isLoading: boolean;
  error: string | null;
  refetch: () => void;
}

/**
 * bb keeps this cache when the plugin updates, so an open window still holds
 * what the other version answered. Such data counts as not loaded yet: bb reads
 * it again when the updated plugin mounts.
 */
function useReadState<T>(
  query: ExperimentalRpcQueryState<T>,
  schema: z.ZodType<T>,
): SubagentReadState<T> {
  const data = useMemo(
    () => schema.safeParse(query.data).data ?? null,
    [query.data, schema],
  );
  const outdated = query.data !== undefined && data === null;
  return {
    data,
    isLoading: query.isLoading || (outdated && query.error === null),
    error: query.error?.message ?? null,
    refetch: () => void query.refetch(),
  };
}

export function useSubagentsList(
  threadId: string,
  enabled = true,
): SubagentReadState<SubagentsListResult> {
  const query = experimental_useRpcQuery({
    contract: serverRpcContract,
    method: "listSubagents",
    input: { threadId },
    enabled: enabled && threadId !== "",
  });
  const { refetch } = query;
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => void refetch(), LIST_READ_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [enabled, refetch]);
  return useReadState(query, subagentsListResultSchema);
}

export function useSubagentDetail(
  threadId: string,
  subagentId: string | null,
  enabled = true,
): SubagentReadState<SubagentDetailResult> {
  const query = experimental_useRpcQuery({
    contract: serverRpcContract,
    method: "getSubagentDetail",
    input: { threadId, subagentId: subagentId ?? "" },
    enabled: enabled && threadId !== "" && subagentId !== null,
  });
  return useReadState(query, subagentDetailResultSchema);
}

/** The time, kept current every `intervalMs`, or left as it is without one. */
export function useNow(intervalMs: number | null): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (intervalMs === null) return;
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
