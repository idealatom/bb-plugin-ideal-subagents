import { statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import {
  experimental_defineHostEntry,
  type ExperimentalHostRpcContext,
  type ExperimentalHostWatchSubscription,
} from "@get-bb/plugin-sdk/host";
import {
  hostContract,
  hostSignals,
  type HostProviderKind,
} from "./contract.js";
import {
  getAgySubagentDetail,
  listAgySubagents,
} from "./src/adapters/host-agy.js";
import {
  getKimiSubagentDetail,
  listKimiSubagents,
} from "./src/adapters/host-kimi.js";
import {
  getOpenCodeSubagentDetail,
  listOpenCodeSubagents,
} from "./src/adapters/host-opencode.js";
import {
  getZcodeSubagentDetail,
  listZcodeSubagents,
} from "./src/adapters/host-zcode.js";
import type {
  HostDetailResult,
  HostListResult,
} from "./src/adapters/shared.js";
import type { SubagentDetail } from "./src/types.js";

interface ReadOptions {
  parentThreadActive?: boolean;
}

interface HostAdapter {
  list(providerThreadId: string, options: ReadOptions): Promise<HostListResult>;
  detail(
    providerThreadId: string,
    subagentId: string,
    options: ReadOptions,
  ): Promise<HostDetailResult>;
  /** Whether a changed file can belong to the thread; without it, any can. */
  concerns?(path: string, providerThreadId: string): boolean;
}

function withoutWarning(
  read: (
    ...args: Parameters<HostAdapter["detail"]>
  ) => Promise<SubagentDetail | null>,
): HostAdapter["detail"] {
  return async (...args) => ({ detail: await read(...args), warning: null });
}

const ADAPTERS: Record<HostProviderKind, HostAdapter> = {
  agy: {
    list: listAgySubagents,
    detail: withoutWarning(getAgySubagentDetail),
  },
  opencode: {
    list: (threadId) => listOpenCodeSubagents(threadId),
    detail: (threadId, id) => getOpenCodeSubagentDetail(threadId, id),
    concerns: (path) => basename(path).startsWith("opencode.db"),
  },
  "kimi-code": {
    list: listKimiSubagents,
    detail: withoutWarning(getKimiSubagentDetail),
  },
  zcode: {
    list: listZcodeSubagents,
    detail: withoutWarning(getZcodeSubagentDetail),
    // Until the thread has a folder, the one all threads share is watched.
    concerns: (path, threadId) => path.split(/[\\/]/u).includes(threadId),
  },
};

const MAX_WATCHED_DIRS = 32;
/** The server renews a watch while someone looks at the thread. */
const WATCH_TTL_MS = 90_000;

interface ThreadWatch {
  dirs: string[];
  subscriptions: ExperimentalHostWatchSubscription[];
  expiry: ReturnType<typeof setTimeout>;
}

const watches = new Map<string, ThreadWatch>();
/** Latest request per thread; one still setting up gives way to a newer one. */
const requests = new Map<string, number>();

function nextRequest(threadId: string): number {
  const request = (requests.get(threadId) ?? 0) + 1;
  requests.set(threadId, request);
  return request;
}

async function unsubscribe(
  subscriptions: readonly ExperimentalHostWatchSubscription[],
): Promise<void> {
  await Promise.allSettled(subscriptions.map((item) => item.dispose()));
}

async function stopWatch(threadId: string): Promise<boolean> {
  const watch = watches.get(threadId);
  if (!watch) return false;
  watches.delete(threadId);
  clearTimeout(watch.expiry);
  await unsubscribe(watch.subscriptions);
  return true;
}

/** Folders to watch for these paths: a file's own, or where it will appear. */
function foldersOf(paths: readonly string[]): string[] {
  const isFolder = (path: string) =>
    statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
  const folders = paths
    .map((path) => (isFolder(path) ? path : dirname(path)))
    .filter(isFolder);
  return [...new Set(folders)].sort().slice(0, MAX_WATCHED_DIRS);
}

type HostContext = ExperimentalHostRpcContext<typeof hostSignals>;

/** Points the thread's watch at the folders its subagents write to now. */
async function watchFolders(
  context: HostContext,
  threadId: string,
  request: number,
  concerns: (path: string) => boolean,
  watchPaths: readonly string[],
): Promise<boolean> {
  const dirs = foldersOf(watchPaths);
  const current = watches.get(threadId);
  if (current?.dirs.join("\0") === dirs.join("\0")) {
    current.expiry.refresh();
    return true;
  }
  const superseded = () =>
    context.signal.aborted ||
    context.lifecycle.signal.aborted ||
    requests.get(threadId) !== request;
  if (superseded()) return false;
  await stopWatch(threadId);

  const subscriptions: ExperimentalHostWatchSubscription[] = [];
  for (const rootPath of dirs) {
    if (superseded()) break;
    try {
      const subscription = await context.experimental_watch(
        { rootPath, debounceMs: 300, maxWaitMs: 1500 },
        async (event) => {
          const relevant =
            event.kind === "rescan-required" ||
            (event.kind === "changed" &&
              event.changes.some(({ path }) =>
                concerns(resolve(rootPath, path)),
              ));
          if (!relevant) return;
          // Fails only while the worker shuts down.
          await context
            .experimental_emitSignal("changed", { threadId })
            .catch(() => undefined);
        },
      );
      subscriptions.push(subscription);
    } catch {
      // The folder went away; the others still report.
    }
  }
  if (superseded() || subscriptions.length === 0) {
    await unsubscribe(subscriptions);
    return false;
  }

  const expiry = setTimeout(() => void stopWatch(threadId), WATCH_TTL_MS);
  expiry.unref();
  watches.set(threadId, { dirs, subscriptions, expiry });
  return true;
}

export default experimental_defineHostEntry({
  contract: hostContract,
  experimental_signals: hostSignals,
  handlers: {
    listHostSubagents: async (
      { threadId, providerKind, providerThreadId, parentThreadActive },
      context,
    ) => {
      const { list, concerns } = ADAPTERS[providerKind];
      const { watchPaths, ...result } = await list(providerThreadId, {
        parentThreadActive,
      });
      // A new subagent writes to a folder that is not watched yet.
      if (watches.has(threadId)) {
        await watchFolders(
          context,
          threadId,
          nextRequest(threadId),
          (path) => concerns?.(path, providerThreadId) ?? true,
          watchPaths,
        );
      }
      return result;
    },

    getHostSubagentDetail: async ({
      providerKind,
      providerThreadId,
      subagentId,
      parentThreadActive,
    }) =>
      ADAPTERS[providerKind].detail(providerThreadId, subagentId, {
        parentThreadActive,
      }),

    watchHostThread: async (
      { threadId, providerKind, providerThreadId },
      context,
    ) => {
      const { list, concerns } = ADAPTERS[providerKind];
      const request = nextRequest(threadId);
      const { watchPaths } = await list(providerThreadId, {});
      return {
        watching: await watchFolders(
          context,
          threadId,
          request,
          (path) => concerns?.(path, providerThreadId) ?? true,
          watchPaths,
        ),
      };
    },

    unwatchHostThread: async ({ threadId }) => {
      nextRequest(threadId);
      return { removed: await stopWatch(threadId) };
    },
  },
  dispose: async () => {
    requests.clear();
    await Promise.all([...watches.keys()].map(stopWatch));
  },
});
