import { useEffect, useRef, useState } from "react";
import { experimental_useRpcQuery, useRpc } from "@get-bb/plugin-sdk/app";
import { serverRpcContract, type ServerRpcContract } from "../../contract.js";
import type {
  SubagentDetailResult,
  SubagentsListResult,
} from "../types.js";

const WATCH_RENEW_INTERVAL_MS = 60_000;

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
  return {
    data: query.data ?? null,
    isLoading: query.isLoading,
    error: query.error?.message ?? null,
    refetch: () => void query.refetch(),
  };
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
  return {
    data: query.data ?? null,
    isLoading: query.isLoading,
    error: query.error?.message ?? null,
    refetch: () => void query.refetch(),
  };
}

let viewerSeq = 0;

/** Asks for prompt updates of the thread's subagents while it is on screen. */
export function useThreadWatchLease(threadId: string): void {
  const rpc = useRpc<ServerRpcContract>();
  const viewerIdRef = useRef<string | null>(null);
  if (viewerIdRef.current === null) {
    viewerSeq += 1;
    viewerIdRef.current = `viewer-${Date.now()}-${viewerSeq}`;
  }

  useEffect(() => {
    const viewerId = viewerIdRef.current!;
    let cancelled = false;
    const renew = () => {
      if (cancelled) return;
      void rpc
        .call("setThreadWatch", { threadId, active: true, viewerId })
        .catch(() => undefined);
    };
    renew();
    const timer = setInterval(renew, WATCH_RENEW_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
      void rpc
        .call("setThreadWatch", { threadId, active: false, viewerId })
        .catch(() => undefined);
    };
  }, [rpc, threadId]);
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
