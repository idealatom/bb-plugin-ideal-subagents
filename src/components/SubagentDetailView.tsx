import { useState } from "react";
import {
  experimental_Icon as BbIcon,
  experimental_useAppPanel,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import type { SubagentDetail, SubagentSummary } from "../types.js";
import { ActivityTimeline, TimelineRow } from "./ActivityTimeline.js";
import { AgentMessage } from "./AgentMessage.js";
import { Duration } from "./Duration.js";
import {
  TASK_PROMPT_TAB_REF,
  copyWithToast,
  formatCompactCount,
  formatCount,
  formatSourceLabel,
  formatStatusLabel,
} from "./format.js";
import { StatusIcon } from "./StatusIcon.js";
import { TaskPromptSection, makePromptFilename } from "./TaskPromptViewer.js";

const FILTER_FROM_CHILDREN = 7;

function Header({ detail }: { detail: SubagentDetail }) {
  const { summary } = detail;
  const { tokens } = summary;
  const tokenCounts = [
    { count: tokens?.total, unit: "tokens" },
    { count: tokens?.input, unit: "in" },
    { count: tokens?.output, unit: "out" },
    { count: tokens?.cacheRead || null, unit: "cache" },
  ]
    .filter(({ count }) => count != null)
    .map(({ count, unit }) => `${formatCompactCount(count!)} ${unit}`);
  const facts = [
    formatStatusLabel(summary.status),
    formatSourceLabel(summary.source),
    summary.subagentType,
    summary.model,
    formatCount(summary.stepCount, "step"),
    summary.toolCallCount > 0 && formatCount(summary.toolCallCount, "tool"),
    <Duration of={summary} />,
    tokenCounts.join(" · "),
    detail.truncated && "(truncated)",
  ].filter(Boolean);
  return (
    <div>
      <div className="flex items-center gap-2">
        <StatusIcon status={summary.status} />
        <h3 className="truncate text-sm font-medium text-foreground">
          {summary.title}
        </h3>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-subtle-foreground">
        {facts.map((fact, position) => (
          <span key={position} className="empty:hidden">
            {fact}
          </span>
        ))}
      </div>
    </div>
  );
}

function Children({
  detail,
  onOpen,
}: {
  detail: SubagentDetail;
  onOpen: (child: SubagentSummary) => void;
}) {
  const [open, setOpen] = useState(true);
  const [filter, setFilter] = useState("");
  const { children, summary } = detail;
  const query = filter.trim().toLowerCase();
  const matching = children.filter(({ title, subagentType, status }) =>
    [title, subagentType, status].some((text) =>
      text?.toLowerCase().includes(query),
    ),
  );
  const label = summary.kind === "workflow" ? "Workers" : "Nested subagents";
  return (
    <TimelineRow
      open={open}
      onOpenChange={setOpen}
      title={`${label} (${children.length})`}
    >
      <div className="space-y-1.5">
        {children.length >= FILTER_FROM_CHILDREN && (
          <input
            type="text"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter workers…"
            className="w-full rounded-md border border-border bg-background px-2.5 py-1 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
        )}
        <div className="max-h-56 space-y-1 overflow-y-auto">
          {matching.map((child) => (
            <button
              key={child.id}
              type="button"
              onClick={() => onOpen(child)}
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
  );
}

function FinalOutput({
  threadId,
  summary,
  content,
}: {
  threadId: string;
  summary: SubagentSummary;
  content: string;
}) {
  const panel = experimental_useAppPanel();
  return (
    <div>
      <AgentMessage threadId={threadId} messageId={summary.id} content={content} />
      <div className="mt-2 flex select-none items-center gap-3 text-xs text-subtle-foreground">
        <button
          type="button"
          onClick={() => void copyWithToast(content, "output")}
          className="inline-flex items-center gap-1 hover:text-foreground"
        >
          <BbIcon name="Copy" className="size-3" />
          <span>Copy</span>
        </button>
        <button
          type="button"
          onClick={() =>
            panel.openTab({
              tab: TASK_PROMPT_TAB_REF,
              params: {
                subagentId: summary.id,
                title: summary.title,
                section: "output",
              },
              title: makePromptFilename(summary.title, "output"),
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
  );
}

/** Everything about one agent; give it a `key` so another one starts folded. */
export function SubagentDetailView({
  threadId,
  detail,
  onOpenChild,
}: {
  threadId: string;
  detail: SubagentDetail;
  onOpenChild: (child: SubagentSummary) => void;
}) {
  const { values } = useSettings();
  const { summary, prompt, children, steps } = detail;
  // A live agent's latest message is still activity, not its result.
  const finalOutput = summary.status === "running" ? null : detail.finalOutput;
  return (
    <>
      <Header detail={detail} />
      {prompt && (
        <TaskPromptSection
          subagentId={summary.id}
          title={summary.title}
          prompt={prompt}
        />
      )}
      {children.length > 0 && <Children detail={detail} onOpen={onOpenChild} />}
      {steps.length > 0 && (
        <ActivityTimeline
          threadId={threadId}
          detail={detail}
          autoExpandThinking={values?.autoExpandThinking}
          hiddenText={finalOutput}
        />
      )}
      {finalOutput && (
        <FinalOutput
          threadId={threadId}
          summary={summary}
          content={finalOutput}
        />
      )}
    </>
  );
}
