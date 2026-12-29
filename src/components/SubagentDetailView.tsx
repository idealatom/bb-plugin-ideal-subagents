import { useState } from "react";
import {
  Markdown,
  experimental_Icon as BbIcon,
  experimental_useAppPanel,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import type {
  SubagentDetail,
  SubagentSummary,
  SubagentTurn,
} from "../types.js";
import { ActivityTimeline, TimelineRow } from "./ActivityTimeline.js";
import { cn } from "./cn.js";
import { CopyButton, QUIET_BUTTON } from "./CopyButton.js";
import {
  TASK_PROMPT_TAB_REF,
  formatCompactCount,
  isTurnRunning,
  totalTokens,
} from "./format.js";
import { StatusIcon } from "./StatusIcon.js";
import { TaskPromptSection, makePromptFilename } from "./TaskPromptViewer.js";

const FILTER_FROM_CHILDREN = 7;

function Stat({
  value,
  unit,
  title,
}: {
  value: string;
  unit: string;
  title?: string;
}) {
  return (
    <div className="flex flex-col-reverse text-right" title={title}>
      <dt className="text-xs leading-4 text-subtle-foreground">{unit}</dt>
      <dd className="text-sm font-medium leading-5 tabular-nums text-foreground">
        {value}
      </dd>
    </div>
  );
}

/** Who the agent is, and beside it how much it did; its time heads the activity. */
function Header({ detail: { summary, turns } }: { detail: SubagentDetail }) {
  const { title, subagentType, model, toolCallCount, tokens } = summary;
  const tokenCount = totalTokens(tokens);
  const tokenParts = [
    { count: tokens?.input, kind: "in" },
    { count: tokens?.output, kind: "out" },
    { count: tokens?.cacheRead, kind: "cached" },
  ].flatMap(({ count, kind }) =>
    count ? [`${formatCompactCount(count)} ${kind}`] : [],
  );
  return (
    <div className="flex justify-between gap-6">
      <div className="flex min-w-0 gap-2">
        <StatusIcon status={summary.status} className="mt-[3px]" />
        <div className="min-w-0">
          <h3
            className="truncate text-sm font-medium leading-5 text-foreground"
            title={title}
          >
            {title}
          </h3>
          <p className="truncate text-xs leading-4 text-subtle-foreground">
            {[subagentType, model].filter(Boolean).join(" · ")}
          </p>
        </div>
      </div>
      <dl className="flex shrink-0 gap-5">
        {turns.length > 1 && <Stat value={String(turns.length)} unit="turns" />}
        {toolCallCount > 0 && (
          <Stat
            value={formatCompactCount(toolCallCount)}
            unit={toolCallCount === 1 ? "tool call" : "tool calls"}
          />
        )}
        {tokenCount > 0 && (
          <Stat
            value={formatCompactCount(tokenCount)}
            unit="tokens"
            title={tokenParts.join(" · ")}
          />
        )}
      </dl>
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
  summary,
  turn,
  content,
}: {
  summary: SubagentSummary;
  turn: SubagentTurn;
  content: string;
}) {
  const panel = experimental_useAppPanel();
  return (
    <div>
      <div className="text-sm text-foreground">
        <Markdown content={content} />
      </div>
      <div className="-mx-1.5 mt-2 flex select-none items-center gap-1 text-subtle-foreground">
        <CopyButton text={content} what="output" labelled />
        <button
          type="button"
          onClick={() =>
            panel.openTab({
              tab: TASK_PROMPT_TAB_REF,
              params: {
                subagentId: summary.id,
                title: summary.title,
                section: "output",
                turn: turn.index,
              },
              title: makePromptFilename(summary.title, "output", turn.index),
            })
          }
          title="Open Final output in new tab"
          aria-label="Open Final output in new tab"
          className={QUIET_BUTTON}
        >
          <span>.md</span>
          <BbIcon name="ArrowUpRight" className="size-3" />
        </button>
      </div>
    </div>
  );
}

/** What the agent was told, what it did, and what it came back with; one of several turns folds. */
function Turn({ detail, turn }: { detail: SubagentDetail; turn: SubagentTurn }) {
  const { values } = useSettings();
  const { summary, turns } = detail;
  const [open, setOpen] = useState(true);
  // A live turn's latest message is still activity, not its result.
  const finalOutput = isTurnRunning(detail, turn) ? null : turn.finalOutput;
  return (
    <>
      {turns.length > 1 && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex w-full cursor-pointer items-center gap-1 text-left text-xs text-subtle-foreground hover:text-foreground"
        >
          <span>Turn {turn.index}</span>
          <BbIcon
            name="ChevronRight"
            aria-hidden
            className={cn(
              "size-3 shrink-0 transition-[rotate] duration-200 ease-out",
              open && "rotate-90",
            )}
          />
          <span className="ml-1 h-px flex-1 bg-border-seam" />
        </button>
      )}
      {open && (
        <>
          {turn.prompt && (
            <TaskPromptSection
              subagentId={summary.id}
              title={summary.title}
              turn={turn.index}
              prompt={turn.prompt}
            />
          )}
          <ActivityTimeline
            detail={detail}
            turn={turn}
            autoExpandThinking={values?.autoExpandThinking}
            hiddenText={finalOutput}
          />
          {finalOutput && (
            <FinalOutput summary={summary} turn={turn} content={finalOutput} />
          )}
        </>
      )}
    </>
  );
}

/** Everything about one agent; give it a `key` so another one starts folded. */
export function SubagentDetailView({
  detail,
  onOpenChild,
}: {
  detail: SubagentDetail;
  onOpenChild: (child: SubagentSummary) => void;
}) {
  return (
    <>
      <Header detail={detail} />
      {detail.children.length > 0 && (
        <Children detail={detail} onOpen={onOpenChild} />
      )}
      {detail.turns.map((turn) => (
        <Turn key={turn.index} detail={detail} turn={turn} />
      ))}
    </>
  );
}
