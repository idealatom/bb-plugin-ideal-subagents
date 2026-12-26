import { Markdown } from "@get-bb/plugin-sdk/app";

/**
 * A subagent's message, marked up like an assistant message of bb's timeline so
 * plugins that look for those (annotations, tables, commit links) find it too.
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
