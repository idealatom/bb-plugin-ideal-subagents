import { useEffect, useMemo, useState } from "react";
import {
  experimental_Icon as BbIcon,
  experimental_copyToClipboard,
  experimental_useAppPanel,
  experimental_useFixedTabTarget,
  experimental_useTabVisible,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import type { SubagentSummary } from "../types.js";
import { ActivityTimeline, TimelineRow } from "./ActivityTimeline.js";
import { AgentMessage } from "./AgentMessage.js";
import {
  TASK_PROMPT_TAB_REF,
  formatCompactCount,
  formatDuration,
  formatSourceLabel,
  formatStatusLabel,
  validateSubagentTabTarget,
  type SubagentTabTarget,
} from "./format.js";
import { StatusIcon } from "./StatusIcon.js";
import {
  useSubagentDetail,
  useSubagentsList,
  useThreadWatchLease,
} from "./useSubagents.js";
import {
  TaskPromptSection,
  makePromptFilename,
} from "./TaskPromptViewer.js";

const SUBAGENTS_FIXED_TAB_REF = {
  id: "subagents",
  context: { kind: "thread" as const },
  availability: "fixed" as const,
  experimental_target: { validate: validateSubagentTabTarget },
};

interface BreadcrumbEntry {
  id: string;
  title: string;
}

export function SubagentsPanelTab({ threadId }: { threadId: string }) {
  const panel = experimental_useAppPanel();
  const isTabVisible = experimental_useTabVisible();
  const targetState = experimental_useFixedTabTarget<SubagentTabTarget>(
    SUBAGENTS_FIXED_TAB_REF,
  );
  const { values } = useSettings();
  const autoExpandMode =
    values?.autoExpandThinking === "all" ||
    values?.autoExpandThinking === "latest"
      ? values.autoExpandThinking
      : "none";

  const {
    data: listData,
    isLoading: isListLoading,
    error: listError,
    refetch: refetchList,
  } = useSubagentsList(threadId, true);

  const subagents = listData?.subagents ?? [];

  // Maintain native host file watch only while tab is visible
  useThreadWatchLease(threadId, isTabVisible);

  const [selectedTopId, setSelectedTopId] = useState<string | null>(null);
  const [drillStack, setDrillStack] = useState<BreadcrumbEntry[]>([]);
  const [promptOpen, setPromptOpen] = useState(false);
  const [workersOpen, setWorkersOpen] = useState(true);
  const [workerFilter, setWorkerFilter] = useState("");

  // Reset navigation and local UI disclosures when thread changes
  useEffect(() => {
    setSelectedTopId(null);
    setDrillStack([]);
    setPromptOpen(false);
    setWorkersOpen(true);
    setWorkerFilter("");
  }, [threadId]);

  // Apply external target from Info tab / Context Card click and clear once consumed
  useEffect(() => {
    const targetId = targetState?.target?.subagentId;
    if (!targetId) return;
    setSelectedTopId(targetId);
    setDrillStack([]);
    setPromptOpen(false);
    targetState.clear();
  }, [targetState?.sequence, targetState?.target?.subagentId]);

  // Default to first top-level item (already sorted running-first, newest-first)
  const effectiveTopId = useMemo(() => {
    // A click in the thread names the launching call rather than the agent.
    const selected =
      selectedTopId === null
        ? undefined
        : subagents.find(
            (s) => s.id === selectedTopId || s.callIds?.includes(selectedTopId),
          );
    return (selected ?? subagents[0])?.id ?? null;
  }, [selectedTopId, subagents]);

  const activeSubagentId =
    drillStack.length > 0
      ? drillStack[drillStack.length - 1]!.id
      : effectiveTopId;

  const {
    data: detailData,
    isLoading: isDetailLoading,
    error: detailError,
    refetch: refetchDetail,
  } = useSubagentDetail(threadId, activeSubagentId, isTabVisible);

  const detail = detailData?.detail ?? null;
  const warning = detailData?.hostWarning ?? listData?.hostWarning ?? null;

  const filteredChildren = useMemo(() => {
    if (!detail) return [];
    const q = workerFilter.trim().toLowerCase();
    if (!q) return detail.children;
    return detail.children.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        (c.subagentType?.toLowerCase().includes(q) ?? false) ||
        c.status.toLowerCase().includes(q),
    );
  }, [detail, workerFilter]);

  const parentBreadcrumb =
    drillStack.length > 1
      ? drillStack[drillStack.length - 2]!
      : drillStack.length === 1
        ? {
            id: effectiveTopId ?? "",
            title:
              subagents.find((s) => s.id === effectiveTopId)?.title ?? "Parent",
          }
        : null;

  const handleSelectTop = (id: string) => {
    setSelectedTopId(id);
    setDrillStack([]);
    setWorkerFilter("");
    setPromptOpen(false);
  };

  const handleDrillInto = (child: SubagentSummary) => {
    setDrillStack((prev) => [...prev, { id: child.id, title: child.title }]);
    setWorkerFilter("");
    setPromptOpen(false);
  };

  const handleBack = () => {
    setDrillStack((prev) => prev.slice(0, -1));
    setWorkerFilter("");
  };

  const handleCopyOutput = async (text: string) => {
    const ok = await experimental_copyToClipboard({ text });
    if (ok) toast.success("Copied output to clipboard");
    else toast.error("Failed to copy output");
  };

  if (listError && subagents.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
        <BbIcon name="AlertCircle" className="size-5 text-destructive" />
        <p>Could not load subagents: {listError}</p>
        <button
          type="button"
          onClick={refetchList}
          className="rounded-md border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
        >
          Retry
        </button>
      </div>
    );
  }

  if (isListLoading && subagents.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-xs text-muted-foreground">
        Loading subagents…
      </div>
    );
  }

  if (subagents.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
        <BbIcon name="Bot" className="size-5 opacity-60" />
        <p>No subagents detected in this thread yet.</p>
      </div>
    );
  }

  // A live agent's latest message is still activity, not its result.
  const finalOutput =
    detail && detail.summary.status !== "running" ? detail.finalOutput : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      {/* Top switcher pills */}
      <div className="flex items-center gap-1.5 overflow-x-auto border-b border-border px-3 py-2">
        {subagents.map((item) => {
          const isSelected = item.id === effectiveTopId;
          const dur = formatDuration(
            item.durationMs,
            item.startedAt,
            item.status,
          );
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelectTop(item.id)}
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors",
                isSelected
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
              {dur && (
                <span className="text-[10px] text-muted-foreground">{dur}</span>
              )}
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => {
            refetchList();
            refetchDetail();
          }}
          title="Refresh subagents"
          aria-label="Refresh subagents"
          className="ml-auto inline-flex shrink-0 items-center justify-center rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <BbIcon name="RotateCcw" className="size-3.5" />
        </button>
      </div>

      {/* Non-fatal host warning banner */}
      {warning && (
        <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/50 px-3 py-1.5 text-[11px] text-muted-foreground">
          <span className="truncate">{warning}</span>
          <button
            type="button"
            onClick={() => {
              refetchList();
              refetchDetail();
            }}
            className="shrink-0 font-medium text-foreground underline"
          >
            Retry
          </button>
        </div>
      )}

      {/* Drill-down breadcrumb */}
      {parentBreadcrumb && (
        <div className="flex items-center gap-2 border-b border-border bg-muted/30 px-3 py-1.5 text-xs">
          <button
            type="button"
            onClick={handleBack}
            aria-label={`Back to ${parentBreadcrumb.title}`}
            className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
          >
            <BbIcon name="ArrowLeft" className="size-3.5" />
            <span>Back to {parentBreadcrumb.title}</span>
          </button>
          <span className="text-muted-foreground">/</span>
          <span className="truncate text-muted-foreground">
            {drillStack[drillStack.length - 1]!.title}
          </span>
        </div>
      )}

      {/* Main scrollable detail body */}
      <div className="flex-1 space-y-4 overflow-y-auto p-3">
        {detailError && (
          <div className="flex items-center justify-between rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <span>{detailError}</span>
            <button
              type="button"
              onClick={refetchDetail}
              className="font-medium underline"
            >
              Retry
            </button>
          </div>
        )}

        {isDetailLoading && !detail && (
          <div className="py-8 text-center text-xs text-muted-foreground">
            Loading subagent details…
          </div>
        )}

        {detail && (
          <>
            <div>
              <div className="flex items-center gap-2">
                <StatusIcon status={detail.summary.status} />
                <h3 className="truncate text-sm font-medium text-foreground">
                  {detail.summary.title}
                </h3>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-subtle-foreground">
                <span>{formatStatusLabel(detail.summary.status)}</span>
                <span>{formatSourceLabel(detail.summary.source)}</span>
                {detail.summary.subagentType && (
                  <span>{detail.summary.subagentType}</span>
                )}
                {detail.summary.model && <span>{detail.summary.model}</span>}
                <span>
                  {detail.summary.stepCount}{" "}
                  {detail.summary.stepCount === 1 ? "step" : "steps"}
                </span>
                {detail.summary.toolCallCount > 0 && (
                  <span>
                    {detail.summary.toolCallCount}{" "}
                    {detail.summary.toolCallCount === 1 ? "tool" : "tools"}
                  </span>
                )}
                {formatDuration(
                  detail.summary.durationMs,
                  detail.summary.startedAt,
                  detail.summary.status,
                ) && (
                  <span>
                    {formatDuration(
                      detail.summary.durationMs,
                      detail.summary.startedAt,
                      detail.summary.status,
                    )}
                  </span>
                )}
                {detail.summary.tokens && (() => {
                  const tokenParts = [
                    detail.summary.tokens.input !== null
                      ? `${formatCompactCount(detail.summary.tokens.input)} in`
                      : null,
                    detail.summary.tokens.output !== null
                      ? `${formatCompactCount(detail.summary.tokens.output)} out`
                      : null,
                    detail.summary.tokens.cacheRead !== null &&
                    detail.summary.tokens.cacheRead > 0
                      ? `${formatCompactCount(detail.summary.tokens.cacheRead)} cache`
                      : null,
                  ].filter((p): p is string => p !== null);
                  return tokenParts.length > 0 ? (
                    <span>{tokenParts.join(" · ")}</span>
                  ) : null;
                })()}
                {detail.truncated && <span>(truncated)</span>}
              </div>
            </div>

            {/* Collapsible task prompt with Markdown rendering & open-in-tab action */}
            {detail.prompt && (
              <TaskPromptSection
                subagentId={detail.summary.id}
                title={detail.summary.title}
                prompt={detail.prompt}
                open={promptOpen}
                onToggleOpen={() => setPromptOpen((v) => !v)}
              />
            )}

            {/* Workers / nested subagents drill-down list */}
            {detail.children.length > 0 && (
              <TimelineRow
                open={workersOpen}
                onOpenChange={setWorkersOpen}
                title={
                  detail.summary.kind === "workflow"
                    ? `Workers (${detail.children.length})`
                    : `Nested subagents (${detail.children.length})`
                }
              >
                <div className="space-y-1.5">
                    {detail.children.length > 6 && (
                      <input
                        type="text"
                        value={workerFilter}
                        onChange={(e) => setWorkerFilter(e.target.value)}
                        placeholder="Filter workers…"
                        className="w-full rounded-md border border-border bg-background px-2.5 py-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                      />
                    )}
                    <div className="max-h-56 space-y-1 overflow-y-auto">
                      {filteredChildren.map((child) => (
                        <button
                          key={child.id}
                          type="button"
                          onClick={() => handleDrillInto(child)}
                          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent"
                        >
                          <StatusIcon status={child.status} />
                          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                            {child.title}
                          </span>
                          {child.subagentType && (
                            <span className="shrink-0 text-[11px] text-muted-foreground">
                              {child.subagentType}
                            </span>
                          )}
                          <BbIcon
                            name="ChevronRight"
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                        </button>
                      ))}
                    </div>
                </div>
              </TimelineRow>
            )}

            {detail.steps.length > 0 && (
              <ActivityTimeline
                key={detail.summary.id}
                threadId={threadId}
                detail={detail}
                autoExpandThinking={autoExpandMode}
                hiddenText={finalOutput}
              />
            )}

            {finalOutput && (
              <div>
                <AgentMessage
                  threadId={threadId}
                  messageId={detail.summary.id}
                  content={finalOutput}
                />
                <div className="mt-2 flex select-none items-center gap-3 text-xs text-subtle-foreground">
                  <button
                    type="button"
                    onClick={() => void handleCopyOutput(finalOutput)}
                    className="inline-flex items-center gap-1 hover:text-foreground"
                  >
                    <BbIcon name="Copy" className="size-3" />
                    <span>Copy</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      panel?.openTab({
                        tab: TASK_PROMPT_TAB_REF,
                        params: {
                          subagentId: detail.summary.id,
                          title: detail.summary.title,
                          section: "output",
                        },
                        title: makePromptFilename(detail.summary.title, "output"),
                      })
                    }
                    title="Open Final output in new tab"
                    aria-label="Open Final output in new tab"
                    className="inline-flex items-center gap-1 hover:text-foreground"
                  >
                    <span>.md</span>
                    <BbIcon name="ArrowUpRight" className="size-3" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
