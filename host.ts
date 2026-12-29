import { basename, dirname, resolve } from "node:path";
import {
  experimental_defineHostEntry,
  type ExperimentalHostRpcContext,
  type ExperimentalHostWatchEvent,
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
import { readClaudePrompt } from "./src/adapters/host-claude.js";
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
import {
  statOf,
  type HostDetailResult,
  type HostListResult,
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

/**
 * How long a thread's folders stay watched after its list was read. One on
 * screen is read again before that (useSubagents.ts).
 */
const WATCH_TTL_MS = 90_000;

/** Null once the folder could not be watched. */
type Subscription = Promise<ExperimentalHostWatchSubscription | null>;

interface ThreadWatch {
  folders: Map<string, Subscription>;
  expiry: ReturnType<typeof setTimeout>;
}

const watches = new Map<string, ThreadWatch>();

async function unsubscribe(subscription: Subscription): Promise<void> {
  await (await subscription)?.dispose().catch(() => undefined);
}

async function stopWatch(threadId: string): Promise<void> {
  const watch = watches.get(threadId);
  if (!watch) return;
  watches.delete(threadId);
  clearTimeout(watch.expiry);
  await Promise.all([...watch.folders.values()].map(unsubscribe));
}

/** Folders to watch for these paths: a file's own, or where it will appear. */
function foldersOf(paths: readonly string[]): Set<string> {
  const isFolder = (path: string) => statOf(path)?.isDirectory() ?? false;
  const folders = new Set<string>();
  for (const path of paths) {
    const folder = isFolder(path) ? path : dirname(path);
    if (folders.size < MAX_WATCHED_DIRS && isFolder(folder)) folders.add(folder);
  }
  return folders;
}

type HostContext = ExperimentalHostRpcContext<typeof hostSignals>;

/** Watches the folders the thread's subagents write to now, and no others. */
function watchFolders(
  context: HostContext,
  threadId: string,
  concerns: (path: string) => boolean,
  watchPaths: readonly string[],
): void {
  const onEvent = async (rootPath: string, event: ExperimentalHostWatchEvent) => {
    const relevant =
      event.kind === "rescan-required" ||
      (event.kind === "changed" &&
        event.changes.some(({ path }) => concerns(resolve(rootPath, path))));
    if (!relevant) return;
    // Fails only while the worker shuts down.
    await context
      .experimental_emitSignal("changed", { threadId })
      .catch(() => undefined);
  };

  let watch = watches.get(threadId);
  if (!watch) {
    const expiry = setTimeout(() => void stopWatch(threadId), WATCH_TTL_MS);
    expiry.unref();
    watch = { folders: new Map(), expiry };
    watches.set(threadId, watch);
  }
  watch.expiry.refresh();

  const { folders } = watch;
  const wanted = foldersOf(watchPaths);
  for (const [rootPath, subscription] of folders) {
    if (wanted.has(rootPath)) continue;
    folders.delete(rootPath);
    void unsubscribe(subscription);
  }
  for (const rootPath of wanted) {
    if (folders.has(rootPath)) continue;
    const subscription = context
      .experimental_watch(
        { rootPath, debounceMs: 300, maxWaitMs: 1500 },
        (event) => onEvent(rootPath, event),
      )
      // The others still report; the next listing tries this one again.
      .catch(() => {
        folders.delete(rootPath);
        return null;
      });
    folders.set(rootPath, subscription);
  }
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
      watchFolders(
        context,
        threadId,
        (path) => concerns?.(path, providerThreadId) ?? true,
        watchPaths,
      );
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

    readClaudePrompt: async (transcript) => ({
      prompt: await readClaudePrompt(transcript),
    }),
  },
  dispose: async () => {
    await Promise.all([...watches.keys()].map(stopWatch));
  },
});
