import { useEffect, useRef } from "react";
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

export function useThreadWatchLease(threadId: string, active: boolean): void {
  const rpc = useRpc<ServerRpcContract>();
  const viewerIdRef = useRef<string | null>(null);
  if (viewerIdRef.current === null) {
    viewerSeq += 1;
    viewerIdRef.current = `viewer-${Date.now()}-${viewerSeq}`;
  }

  useEffect(() => {
    if (!active || !threadId) return;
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
  }, [active, rpc, threadId]);
}
