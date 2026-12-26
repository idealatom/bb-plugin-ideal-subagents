import {
  experimental_InfoList as InfoList,
  experimental_InfoListRow as InfoListRow,
  experimental_useAppPanel,
  type ExperimentalThreadInfoProps,
} from "@get-bb/plugin-sdk/app";
import type { SubagentSummary } from "../types.js";
import {
  SUBAGENTS_TAB_TARGET_REF,
  formatDuration,
  formatStatusLabel,
  formatTokensSummary,
} from "./format.js";
import { StatusIcon } from "./StatusIcon.js";
import { SubagentsSection } from "./SubagentsSection.js";
import { useSubagentsList } from "./useSubagents.js";

function buildRowContext(item: SubagentSummary): string {
  const parts: string[] = [];
  if (item.kind === "workflow" && item.childCount > 0) {
    parts.push(
      item.runningChildCount > 0
        ? `${item.runningChildCount}/${item.childCount} workers`
        : `${item.childCount} workers`,
    );
  } else if (item.latestActivity && item.status === "running") {
    parts.push(item.latestActivity);
  } else if (item.stepCount > 0) {
    parts.push(`${item.stepCount} ${item.stepCount === 1 ? "step" : "steps"}`);
  }
  const tok = formatTokensSummary(item.tokens);
  if (tok) parts.push(tok);
  return parts.join(" · ") || formatStatusLabel(item.status);
}

export function SubagentsInfoSection({ threadId }: ExperimentalThreadInfoProps) {
  const { data } = useSubagentsList(threadId, true);
  const panel = experimental_useAppPanel();
  const items = data?.subagents ?? [];

  if (items.length === 0) return null;

  const runningCount = items.filter((item) => item.status === "running").length;

  return (
    <SubagentsSection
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
        limit={5}
        renderItem={(item) => {
          const duration = formatDuration(
            item.durationMs,
            item.startedAt,
            item.status,
          );
          return (
            <InfoListRow
              leading={<StatusIcon status={item.status} />}
              leadingLabel={formatStatusLabel(item.status)}
              name={item.title}
              context={buildRowContext(item)}
              trailing={
                duration ? (
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {duration}
                  </span>
                ) : undefined
              }
              onSelect={() => {
                panel.openTab({
                  tab: SUBAGENTS_TAB_TARGET_REF,
                  target: { subagentId: item.id },
                });
              }}
            />
          );
        }}
      />
    </SubagentsSection>
  );
}
