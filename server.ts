import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  hostContract,
  hostSignals,
  serverRpcContract,
  type HostProviderKind,
} from "./contract.js";
import {
  SubagentReducer,
  extractProviderThreadId,
  type ReducedThreadEvents,
} from "./src/adapters/bb-events.js";
import {
  LIMITS,
  capList,
  sortSubagents,
  type SubagentSummary,
} from "./src/types.js";

const EVENT_PAGE_LIMIT = 100;
const MAX_CACHED_THREADS = 64;
/** Longer than the pause between a viewer's renewals (useSubagents.ts). */
const VIEWER_LEASE_MS = 95_000;
const WATCH_REFRESH_MIN_INTERVAL_MS = 1_500;

const RELEVANT_EVENT_TYPES = [
  "thread/identity",
  "item/started",
  "item/completed",
  "item/delegation/progress",
  "item/delegation/completed",
  "item/backgroundTask/progress",
  "item/backgroundTask/completed",
  "item/agentMessage/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta",
] as const;

/** Providers that keep their subagents in files of their own. */
const HOST_KIND_BY_PROVIDER: Record<string, HostProviderKind> = {
  agy: "agy",
  antigravity: "agy",
  "acp-antigravity": "agy",
  opencode: "opencode",
  "acp-opencode": "opencode",
  "kimi-code": "kimi-code",
  "acp-kimi-code": "kimi-code",
  zcode: "zcode",
  "acp-zcode": "zcode",
  "acp-zcode-cli": "zcode",
};

interface ThreadEvents {
  lastSeq: number;
  reducer: SubagentReducer;
  /** What the reducer holds, dropped when it reads on. */
  reduced: ReducedThreadEvents | null;
  providerThreadId: string | null;
  /** The thread advanced since the last read. */
  stale: boolean;
  reading: Promise<void> | null;
}

/** Where a thread's subagent files are. */
interface HostSource {
  environmentId: string;
  providerKind: HostProviderKind;
  providerThreadId: string;
}

interface ThreadWatch {
  /** Panels showing the thread; one that stops renewing its lease drops out. */
  viewers: Map<string, ReturnType<typeof setTimeout>>;
  /** What the host watches, once it was asked to. */
  target: { hostId: string; source: HostSource } | null;
  refreshedAt: number;
}

/** A host that read the files knows more about an agent than bb's events. */
function mergeSummaries(
  bbSummaries: readonly SubagentSummary[],
  hostSummaries: readonly SubagentSummary[],
): { items: SubagentSummary[]; truncated: boolean } {
  const byId = new Map(bbSummaries.map((item) => [item.id, item]));
  for (const item of hostSummaries) {
    const callIds = byId.get(item.id)?.callIds;
    byId.set(item.id, callIds ? { ...item, callIds } : item);
  }
  return capList(sortSubagents([...byId.values()]), LIMITS.maxTopLevel);
}

export default async function plugin(bb: BbPluginApi) {
  bb.settings.define({
    showInThreadContextCard: {
      type: "boolean",
      label: "Show in Thread Context Card",
      default: true,
    },
    autoExpandThinking: {
      type: "select",
      label: "Auto-expand Thinking blocks",
      options: ["none", "latest", "all"],
      experimental_optionLabels: {
        none: "Collapsed (default)",
        latest: "Latest active step",
        all: "All steps",
      },
      default: "none",
    },
  });

  const hostClient = bb.hosts.experimental_client({
    contract: hostContract,
    experimental_signals: hostSignals,
  });

  const eventsByThread = new Map<string, ThreadEvents>();
  const watches = new Map<string, ThreadWatch>();

  /** The thread's cached events; the least recently used threads drop out. */
  function cachedEvents(threadId: string): ThreadEvents {
    const events: ThreadEvents = eventsByThread.get(threadId) ?? {
      lastSeq: 0,
      reducer: new SubagentReducer(),
      reduced: null,
      providerThreadId: null,
      stale: true,
      reading: null,
    };
    eventsByThread.delete(threadId);
    eventsByThread.set(threadId, events);
    if (eventsByThread.size > MAX_CACHED_THREADS) {
      const [oldest] = eventsByThread.keys();
      eventsByThread.delete(oldest!);
    }
    return events;
  }

  async function readNewEvents(
    threadId: string,
    events: ThreadEvents,
  ): Promise<void> {
    events.stale = false;
    try {
      for (;;) {
        const rows = await bb.sdk.threads.events.list({
          threadId,
          ...(events.lastSeq > 0 ? { afterSeq: events.lastSeq } : {}),
          limit: EVENT_PAGE_LIMIT,
          order: "asc",
          types: RELEVANT_EVENT_TYPES,
        });
        const last = rows.at(-1);
        if (!last) return;
        for (const row of rows) events.reducer.apply(row);
        events.reduced = null;
        events.lastSeq = last.seq;
        events.providerThreadId ??= extractProviderThreadId(rows);
        if (rows.length < EVENT_PAGE_LIMIT) return;
      }
    } catch (err) {
      events.stale = true;
      throw err;
    }
  }

  /** The thread's events as of this call, read once for all who ask at a time. */
  async function loadThreadEvents(threadId: string): Promise<ThreadEvents> {
    const events = cachedEvents(threadId);
    // A read under way may have started before the event this call is about.
    await events.reading;
    if (events.stale) {
      events.reading ??= readNewEvents(threadId, events).finally(() => {
        events.reading = null;
      });
      await events.reading;
    }
    return events;
  }

  async function readThread(threadId: string): Promise<{
    providerId: string;
    parentThreadActive: boolean;
    source: HostSource | null;
    reduced: ReducedThreadEvents;
  }> {
    const [thread, events] = await Promise.all([
      bb.sdk.threads.get({ threadId }),
      loadThreadEvents(threadId),
    ]);
    const { providerId, environmentId, status } = thread;
    const { providerThreadId } = events;
    const providerKind = HOST_KIND_BY_PROVIDER[providerId];
    return {
      providerId,
      parentThreadActive: status === "active",
      source:
        providerKind && environmentId && providerThreadId
          ? { environmentId, providerKind, providerThreadId }
          : null,
      reduced: (events.reduced ??= events.reducer.snapshot()),
    };
  }

  async function findHost({ environmentId }: HostSource): Promise<string> {
    return (await bb.sdk.environments.get({ environmentId })).hostId;
  }

  /** Asks the host that has the files; without it bb's events have to do. */
  async function askHost<T extends { warning: string | null }>(
    source: HostSource | null,
    ask: (source: HostSource, hostId: string) => Promise<T>,
  ): Promise<{ answer: T | null; hostWarning: string | null }> {
    if (!source) return { answer: null, hostWarning: null };
    try {
      const answer = await ask(source, await findHost(source));
      return { answer, hostWarning: answer.warning };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return { answer: null, hostWarning: `Host data unavailable: ${reason}` };
    }
  }

  /** Watching only makes updates prompt, so a host that is away is no error. */
  async function startHostWatch(
    threadId: string,
    { hostId, source }: NonNullable<ThreadWatch["target"]>,
  ): Promise<void> {
    const { providerKind, providerThreadId } = source;
    await hostClient
      .call(
        "watchHostThread",
        { threadId, providerKind, providerThreadId },
        { hostId },
      )
      .catch(() => undefined);
  }

  async function dropWatch(threadId: string): Promise<void> {
    const watch = watches.get(threadId);
    if (!watch) return;
    watches.delete(threadId);
    for (const lease of watch.viewers.values()) clearTimeout(lease);
    if (!watch.target) return;
    await hostClient
      .call("unwatchHostThread", { threadId }, { hostId: watch.target.hostId })
      .catch(() => undefined);
  }

  async function releaseViewer(threadId: string, viewerId: string): Promise<void> {
    const watch = watches.get(threadId);
    if (!watch) return;
    clearTimeout(watch.viewers.get(viewerId));
    watch.viewers.delete(viewerId);
    if (watch.viewers.size === 0) await dropWatch(threadId);
  }

  bb.rpc.register(serverRpcContract, {
    listSubagents: async ({ threadId }, ctx) => {
      const { providerId, parentThreadActive, source, reduced } =
        await readThread(threadId);
      const { answer, hostWarning } = await askHost(
        source,
        ({ providerKind, providerThreadId }, hostId) =>
          hostClient.call(
            "listHostSubagents",
            { providerKind, providerThreadId, parentThreadActive },
            { hostId, signal: ctx.experimental_signal },
          ),
      );
      const merged = mergeSummaries(reduced.summaries, answer?.summaries ?? []);
      return {
        threadId,
        providerId,
        subagents: merged.items,
        truncated:
          reduced.truncated || merged.truncated || (answer?.truncated ?? false),
        hostWarning,
      };
    },

    getSubagentDetail: async ({ threadId, subagentId }, ctx) => {
      const { parentThreadActive, source, reduced } = await readThread(threadId);
      const { answer, hostWarning } = await askHost(
        source,
        ({ providerKind, providerThreadId }, hostId) =>
          hostClient.call(
            "getHostSubagentDetail",
            { providerKind, providerThreadId, subagentId, parentThreadActive },
            { hostId, signal: ctx.experimental_signal },
          ),
      );
      return {
        threadId,
        detail: answer?.detail ?? reduced.details.get(subagentId) ?? null,
        hostWarning,
      };
    },

    setThreadWatch: async ({ threadId, active, viewerId }) => {
      if (!active) {
        await releaseViewer(threadId, viewerId);
        return { ok: true };
      }
      const watch: ThreadWatch = watches.get(threadId) ?? {
        viewers: new Map(),
        target: null,
        refreshedAt: 0,
      };
      watches.set(threadId, watch);
      clearTimeout(watch.viewers.get(viewerId));
      const lease = setTimeout(
        () => void releaseViewer(threadId, viewerId),
        VIEWER_LEASE_MS,
      );
      lease.unref();
      watch.viewers.set(viewerId, lease);

      const { source } = await readThread(threadId);
      if (!source) return { ok: true };
      const target = { source, hostId: await findHost(source) };
      // The last viewer may have left while the thread was read.
      if (watches.get(threadId) !== watch) return { ok: true };
      watch.target = target;
      await startHostWatch(threadId, target);
      return { ok: true };
    },
  });

  const notifyThreadChanged = (threadId: string) => {
    bb.rpc.experimental_invalidate([`subagents:${threadId}`]);
  };

  bb.events.on("experimental_thread.events", ({ thread }) => {
    const events = eventsByThread.get(thread.id);
    if (events) events.stale = true;
    notifyThreadChanged(thread.id);

    // A new subagent writes to a folder the host does not watch yet.
    const watch = watches.get(thread.id);
    if (
      watch?.target &&
      Date.now() - watch.refreshedAt >= WATCH_REFRESH_MIN_INTERVAL_MS
    ) {
      watch.refreshedAt = Date.now();
      void startHostWatch(thread.id, watch.target);
    }
  });

  const unsubscribeSignal = hostClient.experimental_onSignal(
    "changed",
    ({ payload }) => notifyThreadChanged(payload.threadId),
  );

  // A worker that restarts has forgotten its watches.
  const unsubscribeWorkerExit = hostClient.experimental_onWorkerExit(
    ({ hostId }) => {
      for (const [threadId, { target }] of watches) {
        if (target?.hostId === hostId) void startHostWatch(threadId, target);
      }
    },
  );

  bb.events.on("thread.deleted", ({ thread }) => {
    eventsByThread.delete(thread.id);
    void dropWatch(thread.id);
  });

  bb.onDispose(async () => {
    unsubscribeSignal();
    unsubscribeWorkerExit();
    await Promise.all([...watches.keys()].map(dropWatch));
  });
}
