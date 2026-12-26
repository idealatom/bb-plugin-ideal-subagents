import type { ReactNode } from "react";
import {
  experimental_Icon as BbIcon,
  experimental_InfoList as InfoList,
  experimental_InfoSection as InfoSection,
  experimental_ThreadContextCardRow as Row,
  experimental_useAppPanel,
  useSettings,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk/app";
import type { SubagentSummary } from "../types.js";
import {
  SUBAGENTS_TAB_REF,
  formatCount,
  formatDuration,
  formatTimeAgo,
  formatTokensSummary,
} from "./format.js";
import { StatusIcon } from "./StatusIcon.js";
import { useNow, useSubagentsList } from "./useSubagents.js";

// bb types the label as a string but draws it as plain content of the button
// that folds the section, which is the only place for an icon and an arrow. The
// card also names its section after the label, and gets the text alone.
const HEADING: string = Object.create(
  <span className="inline-flex items-center gap-1.5 align-top">
    <BbIcon name="Bot" className="size-3.5 shrink-0" aria-hidden />
    Subagents
    <BbIcon
      name="ChevronRight"
      className="size-3 shrink-0 transition-[rotate] duration-200 ease-out [[aria-expanded=true]_&]:rotate-90"
      aria-hidden
    />
  </span>,
  { toString: { value: () => "Subagents" } },
);

/** What a running agent is doing, or how much a finished one did. */
function describeWork(item: SubagentSummary): string {
  const parts: string[] = [];
  if (item.kind === "workflow" && item.childCount > 0) {
    parts.push(
      item.runningChildCount > 0
        ? `${item.runningChildCount}/${item.childCount} workers`
        : formatCount(item.childCount, "worker"),
    );
  } else if (item.latestActivity && item.status === "running") {
    parts.push(item.latestActivity);
  } else if (item.stepCount > 0) {
    parts.push(formatCount(item.stepCount, "step"));
  }
  const tokens = formatTokensSummary(item.tokens);
  if (tokens) parts.push(tokens);
  return parts.join(" · ");
}

/**
 * "Running 3m 12s", or how long it ran and, in a column of its own, how long
 * ago it ended, with the exact time in the tooltip.
 */
function describeTime(
  item: SubagentSummary,
  now: number,
): { label: ReactNode; tooltip: string } {
  const duration = formatDuration(item.durationMs, item.startedAt, item.status);
  if (item.status === "running") {
    const label = duration ? `Running ${duration}` : "Running";
    return { label, tooltip: label };
  }
  const ended = item.finishedAt ? new Date(item.finishedAt) : null;
  return {
    label: (
      <>
        {duration && <span>{duration}</span>}
        {ended && (
          <span className="min-w-15 text-right">{formatTimeAgo(ended, now)}</span>
        )}
      </>
    ),
    tooltip: [
      duration && `Ran ${duration}`,
      ended &&
        `ended ${ended.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`,
    ]
      .filter(Boolean)
      .join(", "),
  };
}

function SubagentsSection({
  threadId,
  place,
}: {
  threadId: string;
  place: "card" | "info";
}) {
  const { data } = useSubagentsList(threadId);
  const panel = experimental_useAppPanel();
  const items = data?.subagents ?? [];
  const runningCount = items.filter((item) => item.status === "running").length;
  const now = useNow(runningCount > 0 ? 1_000 : 60_000);
  if (items.length === 0) return null;

  return (
    <InfoSection
      label={HEADING}
      count={items.length}
      trailing={
        runningCount > 0 ? (
          <span className="text-xs text-primary">{runningCount} running</span>
        ) : undefined
      }
    >
      <InfoList
        items={items}
        getKey={(item) => item.id}
        limit={place === "card" ? 4 : 5}
        renderItem={(item) => {
          const time = describeTime(item, now);
          const work = place === "info" ? describeWork(item) : "";
          return (
            // The row pads itself for the card; the Info tab has no room for it.
            <li className={place === "info" ? "-mx-2 list-none" : "list-none"}>
              <Row
                leading={<StatusIcon status={item.status} />}
                label={
                  <>
                    <span>{item.title}</span>
                    {work && (
                      <span className="ml-1.5 text-2xs text-subtle-foreground">
                        {work}
                      </span>
                    )}
                  </>
                }
                trailing={time.label}
                title={[item.title, time.tooltip].filter(Boolean).join("\n")}
                onClick={() => {
                  panel.openTab({
                    tab: SUBAGENTS_TAB_REF,
                    target: { subagentId: item.id },
                  });
                }}
              />
            </li>
          );
        }}
      />
    </InfoSection>
  );
}

export function SubagentsInfoSection({ threadId }: ExperimentalThreadInfoProps) {
  return <SubagentsSection threadId={threadId} place="info" />;
}

export function SubagentsContextCard({
  threadId,
}: ExperimentalThreadContextCardProps) {
  const { values } = useSettings();
  if (values?.showInThreadContextCard === false) return null;
  return <SubagentsSection threadId={threadId} place="card" />;
}
