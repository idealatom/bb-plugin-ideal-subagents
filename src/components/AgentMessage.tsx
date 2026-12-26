import { Markdown } from "@get-bb/plugin-sdk/app";

/**
 * A subagent's message. Plugins that add to the text of assistant messages
 * (table buttons, commit links) know it by `data-message-column`.
 */
export function AgentMessage({ content }: { content: string }) {
  return (
    <div data-message-column="assistant" className="text-sm text-foreground">
      <Markdown content={content} />
    </div>
  );
}
