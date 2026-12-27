import { useEffect } from "react";
import { experimental_useAppPanel } from "@get-bb/plugin-sdk/app";
import type { SubagentSummary } from "../types.js";
import { SUBAGENTS_TAB_REF } from "./format.js";
import { useSubagentsList } from "./useSubagents.js";

/** The launching call's id when `target` is in the header of a subagent's row. */
function subagentCallId(target: Element, threadId: string): string | null {
  const row = target.closest<HTMLElement>("[data-timeline-row-id]");
  const rowId = row?.dataset.timelineRowId;
  const prefix = `${threadId}:delegation:`;
  if (!rowId?.startsWith(prefix)) return null;
  // Until the agent's first step the row has no toggle: it is all header.
  const header = row?.querySelector("button[aria-expanded]") ?? row;
  return header?.contains(target) ? rowId.slice(prefix.length) : null;
}

/**
 * Selects an agent's line in the strip of background work above the composer,
 * alone there or in the unfolded list. bb puts nothing but its title on it.
 */
function stripLine({ title }: SubagentSummary): string {
  const text = `[title=${JSON.stringify(title)}]`;
  return `[aria-label^="Background agent: "]:has(${text}), #thread-background-commands-card-body :has(> ${text})`;
}

/**
 * Opens a subagent clicked in the thread in the Subagents tab: its row, instead
 * of expanding in place, and its line above the composer, which does nothing in
 * bb and only gets its looks here. bb has no slot for either, so this takes the
 * click before React sees it.
 */
export function VisibleThread({ threadId }: { threadId: string }) {
  const panel = experimental_useAppPanel();
  const { data } = useSubagentsList(threadId);
  const running = data?.subagents.filter(({ status }) => status === "running");
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const { target } = event;
      if (!(target instanceof Element)) return;
      const subagentId =
        subagentCallId(target, threadId) ??
        // The line has bb's own Stop button.
        (target.closest("button")
          ? undefined
          : running?.find((agent) => target.closest(stripLine(agent)))?.id);
      if (!subagentId) return;
      const opened = panel.openTab({
        tab: SUBAGENTS_TAB_REF,
        target: { subagentId },
      });
      // bb unfolds the row of the agent at work by itself: let it fold that.
      if (!opened || target.closest('button[aria-expanded="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("click", onClick, { capture: true });
    return () => document.removeEventListener("click", onClick, { capture: true });
  }, [panel, threadId, running]);
  if (!running?.length) return null;
  return (
    <style>
      {`:is(${running.map(stripLine).join()}) {
        cursor: pointer;
        &:hover { background: var(--state-hover); }
      }`}
    </style>
  );
}
