import { useEffect } from "react";
import { experimental_useAppPanel } from "@get-bb/plugin-sdk/app";
import { SUBAGENTS_TAB_REF } from "./format.js";

/** The launching call's id when `target` is in the header of a subagent's row. */
function subagentCallId(
  target: EventTarget | null,
  threadId: string,
): string | null {
  if (!(target instanceof Element)) return null;
  const row = target
    .closest("button[aria-expanded]")
    ?.closest<HTMLElement>("[data-timeline-row-id]");
  const rowId = row?.dataset.timelineRowId;
  const prefix = `${threadId}:delegation:`;
  return rowId?.startsWith(prefix) ? rowId.slice(prefix.length) : null;
}

/**
 * Draws nothing: opens a subagent clicked in the thread in the Subagents tab
 * instead of expanding it in place. bb has no slot for its own subagent rows,
 * so this takes the click before React sees it.
 */
export function VisibleThread({ threadId }: { threadId: string }) {
  const panel = experimental_useAppPanel();
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const callId = subagentCallId(event.target, threadId);
      if (callId === null) return;
      const opened = panel.openTab({
        tab: SUBAGENTS_TAB_REF,
        target: { subagentId: callId },
      });
      if (!opened) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("click", onClick, { capture: true });
    return () => document.removeEventListener("click", onClick, { capture: true });
  }, [panel, threadId]);
  return null;
}
