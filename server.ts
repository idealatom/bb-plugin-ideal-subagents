import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  hostContract,
  hostSignals,
  serverRpcContract,
  type HostProviderKind,
} from "./contract.js";
import { SubagentReducer } from "./src/adapters/bb-events.js";
import {
  LIMITS,
  capList,
  sortSubagents,
  type SubagentSummary,
} from "./src/types.js";

const EVENT_PAGE_LIMIT = 100;
const MAX_CACHED_THREADS = 64;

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

/** A host that read the files knows more about an agent than bb's events. */
function mergeSummaries(
  bbSummaries: readonly SubagentSummary[],
  hostSummaries: readonly SubagentSummary[],
): { items: SubagentSummary[]; truncated: boolean } {
  const byId = new Map(
    [...bbSummaries, ...hostSummaries].map((item) => [item.id, item]),
  );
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

  /** The thread's cached events; the least recently used threads drop out. */
  function cachedEvents(threadId: string): ThreadEvents {
    const events: ThreadEvents = eventsByThread.get(threadId) ?? {
      lastSeq: 0,
      reducer: new SubagentReducer(),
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
        for (const row of rows) {
          events.reducer.apply(row);
          if (row.type === "thread/identity") {
            events.providerThreadId ??= row.data.providerThreadId;
          }
        }
        events.lastSeq = last.seq;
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
    // A read under way may have begun before the thread last advanced, the one
    // after it did not. What comes later still is for the next call.
    for (let read = 0; read < 2 && (events.stale || events.reading); read++) {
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
    reducer: SubagentReducer;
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
      reducer: events.reducer,
    };
  }

  /** Asks the host that has the files; without it bb's events have to do. */
  async function askHost<T extends { warning: string | null }>(
    source: HostSource | null,
    ask: (source: HostSource, hostId: string) => Promise<T>,
  ): Promise<{ answer: T | null; hostWarning: string | null }> {
    if (!source) return { answer: null, hostWarning: null };
    try {
      const { environmentId } = source;
      const { hostId } = await bb.sdk.environments.get({ environmentId });
      const answer = await ask(source, hostId);
      return { answer, hostWarning: answer.warning };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return { answer: null, hostWarning: `Host data unavailable: ${reason}` };
    }
  }

  bb.rpc.register(serverRpcContract, {
    listSubagents: async ({ threadId }, ctx) => {
      const { providerId, parentThreadActive, source, reducer } =
        await readThread(threadId);
      const { answer, hostWarning } = await askHost(
        source,
        ({ providerKind, providerThreadId }, hostId) =>
          hostClient.call(
            "listHostSubagents",
            { threadId, providerKind, providerThreadId, parentThreadActive },
            { hostId, signal: ctx.experimental_signal },
          ),
      );
      const own = reducer.list();
      const merged = mergeSummaries(own.summaries, answer?.summaries ?? []);
      return {
        threadId,
        providerId,
        subagents: merged.items,
        truncated:
          own.truncated || merged.truncated || (answer?.truncated ?? false),
        hostWarning,
      };
    },

    getSubagentDetail: async ({ threadId, subagentId }, ctx) => {
      const { parentThreadActive, source, reducer } = await readThread(threadId);
      const id = reducer.agentIdOf(subagentId);
      const { answer, hostWarning } = await askHost(
        source,
        ({ providerKind, providerThreadId }, hostId) =>
          hostClient.call(
            "getHostSubagentDetail",
            {
              providerKind,
              providerThreadId,
              subagentId: id,
              parentThreadActive,
            },
            { hostId, signal: ctx.experimental_signal },
          ),
      );
      return {
        threadId,
        detail: answer?.detail ?? reducer.detail(id),
        hostWarning,
      };
    },

  });

  const notifyThreadChanged = (threadId: string) => {
    bb.rpc.experimental_invalidate([`subagents:${threadId}`]);
  };

  bb.events.on("experimental_thread.events", ({ thread }) => {
    const events = eventsByThread.get(thread.id);
    if (events) events.stale = true;
    notifyThreadChanged(thread.id);
  });

  const unsubscribeSignal = hostClient.experimental_onSignal(
    "changed",
    ({ payload }) => notifyThreadChanged(payload.threadId),
  );

  bb.events.on("thread.deleted", ({ thread }) => {
    eventsByThread.delete(thread.id);
  });

  bb.onDispose(unsubscribeSignal);
}
