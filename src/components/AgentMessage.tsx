import { useEffect, type RefObject } from "react";
import { Markdown } from "@get-bb/plugin-sdk/app";

interface MessageSelection {
  text: string;
  rect: DOMRect;
  anchorPoint: { x: number; y: number };
}

interface HostFiber {
  memoizedProps: {
    onSelectProse?: (selection: MessageSelection) => void;
  } | null;
  return: HostFiber | null;
}

/**
 * bb opens its selection menu, with every plugin's `messageAction` in it, only
 * for messages it renders itself, and the SDK offers no way to ask for it. This
 * takes the callback those messages report a selection to from React's own data
 * on the thread's newest message. It is not a public API: if bb renames the
 * prop, selecting text here opens no menu and nothing else changes.
 */
function findSelectionReporter(threadId: string) {
  const messages = document.querySelectorAll(
    `[data-timeline-row-list] [data-timeline-row-id^="${CSS.escape(threadId)}:assistant:"] [data-markdown-preview]`,
  );
  const newest = messages[messages.length - 1];
  if (!newest) return undefined;
  const key = Object.keys(newest).find((name) => name.startsWith("__reactFiber$"));
  let fiber = key
    ? (newest as unknown as Record<string, HostFiber | null>)[key]
    : null;
  while (fiber) {
    if (fiber.memoizedProps?.onSelectProse) return fiber.memoizedProps.onSelectProse;
    fiber = fiber.return;
  }
  return undefined;
}

const withoutSpaces = (text: string) => text.replace(/\s+/gu, "");

const MESSAGE = "[data-sidebar-swipe-selectable]";

/** Dragging past the end of a message leaves the range ending outside it. */
function isSelectionOf(container: HTMLElement, range: Range, text: string) {
  return (
    container.contains(range.commonAncestorContainer) ||
    (range.intersectsNode(container) &&
      withoutSpaces(container.textContent ?? "").includes(withoutSpaces(text)))
  );
}

function reportSelection(
  threadId: string,
  container: HTMLElement | null,
  anchorPoint: MessageSelection["anchorPoint"],
): void {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  const text = selection.toString().trim();
  const rect = Array.from(range.getClientRects()).find(
    ({ width, height }) => width > 0 || height > 0,
  );
  const messages = container?.querySelectorAll<HTMLElement>(MESSAGE) ?? [];
  const inMessage = Array.from(messages).some((message) =>
    isSelectionOf(message, range, text),
  );
  if (text && rect && inMessage) {
    findSelectionReporter(threadId)?.({ text, rect, anchorPoint });
  }
}

/** Opens bb's selection menu for text selected in a message in `container`. */
export function useSelectionActions(
  threadId: string,
  container: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    let settled: ReturnType<typeof setTimeout> | undefined;
    // On the document: a drag may start or end beside the message, or over
    // controls another plugin floats next to it.
    const onPointerUp = (event: PointerEvent) => {
      const anchorPoint = { x: event.clientX, y: event.clientY };
      clearTimeout(settled);
      // The browser settles the selection after pointerup.
      settled = setTimeout(
        () => reportSelection(threadId, container.current, anchorPoint),
        0,
      );
    };
    document.addEventListener("pointerup", onPointerUp, { capture: true });
    return () => {
      clearTimeout(settled);
      document.removeEventListener("pointerup", onPointerUp, { capture: true });
    };
  }, [container, threadId]);
}

/**
 * A subagent's message, marked up like an assistant message of bb's timeline so
 * plugins that look for those (line replies, comment highlights) find it too.
 */
export function AgentMessage({
  threadId,
  messageId,
  content,
}: {
  threadId: string;
  messageId: string;
  content: string;
}) {
  return (
    <div
      data-timeline-row-id={`${threadId}:assistant:${messageId}`}
      className="text-sm text-foreground"
    >
      <div data-message-column="assistant">
        <div data-sidebar-swipe-selectable="true">
          <Markdown content={content} />
        </div>
      </div>
    </div>
  );
}
