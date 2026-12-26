import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  experimental_Icon as BbIcon,
  experimental_useFixedTabTarget,
  experimental_useTabVisible,
} from "@get-bb/plugin-sdk/app";
import type { SubagentSummary } from "../types.js";
import { useSelectionActions } from "./AgentMessage.js";
import { cn } from "./cn.js";
import { Duration } from "./Duration.js";
import {
  SUBAGENTS_TAB_REF,
  validateSubagentTabTarget,
  type SubagentTabTarget,
} from "./format.js";
import { StatusIcon } from "./StatusIcon.js";
import { SubagentDetailView } from "./SubagentDetailView.js";
import { useSubagentDetail, useSubagentsList } from "./useSubagents.js";

const TARGETED_TAB_REF = {
  ...SUBAGENTS_TAB_REF,
  experimental_target: { validate: validateSubagentTabTarget },
};

function Placeholder({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
      {children}
    </div>
  );
}

function SwitcherPill({
  item,
  selected,
  onSelect,
}: {
  item: SubagentSummary;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors",
        selected
          ? "bg-secondary text-foreground"
          : "text-muted-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      <StatusIcon status={item.status} />
      <span className="max-w-[160px] truncate">{item.title}</span>
      {item.childCount > 0 && (
        <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">
          {item.childCount}
        </span>
      )}
      <span className="text-[10px] text-muted-foreground">
        <Duration of={item} />
      </span>
    </button>
  );
}

export function SubagentsPanelTab({ threadId }: { threadId: string }) {
  return <SubagentsPanel key={threadId} threadId={threadId} />;
}

function SubagentsPanel({ threadId }: { threadId: string }) {
  const isTabVisible = experimental_useTabVisible();
  const tabTarget =
    experimental_useFixedTabTarget<SubagentTabTarget>(TARGETED_TAB_REF);
  /** The chosen agent, then each one opened from the one before it. */
  const [trail, setTrail] = useState<{ id: string; title: string }[]>([]);
  const content = useRef<HTMLDivElement>(null);
  useSelectionActions(threadId, content);

  const list = useSubagentsList(threadId);
  const subagents = list.data?.subagents ?? [];
  const [chosen = subagents[0], ...nested] = trail;
  // A click in the thread names the launching call rather than the agent.
  const selected = subagents.find(
    ({ id, callIds }) =>
      id === chosen?.id || callIds?.includes(chosen?.id ?? ""),
  );
  const shown = nested.at(-1) ?? selected ?? chosen;
  const parent = trail.at(-2);
  const { data, isLoading, error, refetch } = useSubagentDetail(
    threadId,
    shown?.id ?? null,
    isTabVisible,
  );
  const refresh = () => {
    list.refetch();
    refetch();
  };

  const targetId = tabTarget?.target?.subagentId;
  useEffect(() => {
    if (!targetId) return;
    setTrail([{ id: targetId, title: "" }]);
    tabTarget.clear();
  }, [tabTarget?.sequence, targetId]);

  if (!shown) {
    if (list.error) {
      return (
        <Placeholder>
          <BbIcon name="AlertCircle" className="size-5 text-destructive" />
          <p>Could not load subagents: {list.error}</p>
          <button
            type="button"
            onClick={list.refetch}
            className="rounded-md border border-border bg-secondary px-3 py-1.5 font-medium text-foreground hover:bg-accent"
          >
            Retry
          </button>
        </Placeholder>
      );
    }
    if (list.isLoading) return <Placeholder>Loading subagents…</Placeholder>;
    return (
      <Placeholder>
        <BbIcon name="Bot" className="size-5 opacity-60" />
        <p>No subagents detected in this thread yet.</p>
      </Placeholder>
    );
  }

  const detail = data?.detail;
  const warning = data?.hostWarning ?? list.data?.hostWarning;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <div className="flex items-center gap-1.5 overflow-x-auto border-b border-border px-3 py-2">
        {subagents.map((item) => (
          <SwitcherPill
            key={item.id}
            item={item}
            selected={item === selected}
            onSelect={() => setTrail([item])}
          />
        ))}
        <button
          type="button"
          onClick={refresh}
          title="Refresh subagents"
          aria-label="Refresh subagents"
          className="ml-auto inline-flex shrink-0 items-center justify-center rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <BbIcon name="RotateCcw" className="size-3.5" />
        </button>
      </div>

      {warning && (
        <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-3 py-1.5 text-[11px] text-muted-foreground">
          <span className="truncate">{warning}</span>
          <button
            type="button"
            onClick={refresh}
            className="shrink-0 font-medium text-foreground underline"
          >
            Retry
          </button>
        </div>
      )}

      {parent && (
        <div className="flex items-center gap-2 border-b border-border bg-muted/30 px-3 py-1.5 text-xs">
          <button
            type="button"
            onClick={() => setTrail(trail.slice(0, -1))}
            aria-label={`Back to ${parent.title}`}
            className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
          >
            <BbIcon name="ArrowLeft" className="size-3.5" />
            <span>Back to {parent.title}</span>
          </button>
          <span className="text-muted-foreground">/</span>
          <span className="truncate text-muted-foreground">{shown.title}</span>
        </div>
      )}

      <div ref={content} className="flex-1 space-y-4 overflow-y-auto p-3">
        {error && (
          <div className="flex items-center justify-between rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <span>{error}</span>
            <button
              type="button"
              onClick={refetch}
              className="font-medium underline"
            >
              Retry
            </button>
          </div>
        )}
        {isLoading && !detail && (
          <div className="py-8 text-center text-xs text-muted-foreground">
            Loading subagent details…
          </div>
        )}
        {detail === null && (
          <div className="py-8 text-center text-xs text-muted-foreground">
            Nothing is known about this subagent yet.
          </div>
        )}
        {detail && (
          <SubagentDetailView
            key={detail.summary.id}
            threadId={threadId}
            detail={detail}
            onOpenChild={(child) =>
              setTrail([...trail.slice(0, -1), detail.summary, child])
            }
          />
        )}
      </div>
    </div>
  );
}
