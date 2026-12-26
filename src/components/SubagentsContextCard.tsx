import {
  experimental_InfoList as InfoList,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useAppPanel,
  useSettings,
  type ExperimentalThreadContextCardProps,
} from "@get-bb/plugin-sdk/app";
import { SUBAGENTS_TAB_TARGET_REF, formatDuration } from "./format.js";
import { StatusIcon } from "./StatusIcon.js";
import { SubagentsSection } from "./SubagentsSection.js";
import { useSubagentsList } from "./useSubagents.js";

export function SubagentsContextCard({
  threadId,
}: ExperimentalThreadContextCardProps) {
  const { values } = useSettings();
  const enabled = values?.showInThreadContextCard !== false;
  const { data } = useSubagentsList(threadId, enabled);
  const panel = experimental_useAppPanel();

  if (!enabled) return null;
  const items = data?.subagents ?? [];
  if (items.length === 0) return null;

  return (
    <SubagentsSection count={items.length}>
      <InfoList
        items={items}
        getKey={(item) => item.id}
        limit={4}
        renderItem={(item) => (
          <ThreadContextCardRow
            leading={<StatusIcon status={item.status} />}
            label={item.title}
            trailing={
              item.status === "running"
                ? "Running"
                : (formatDuration(
                    item.durationMs,
                    item.startedAt,
                    item.status,
                  ) ?? "Done")
            }
            onClick={() => {
              panel.openTab({
                tab: SUBAGENTS_TAB_TARGET_REF,
                target: { subagentId: item.id },
              });
            }}
          />
        )}
      />
    </SubagentsSection>
  );
}
