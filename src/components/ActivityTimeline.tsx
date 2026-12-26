import { useState, type ReactNode } from "react";
import {
  Markdown,
  experimental_Icon as BbIcon,
} from "@get-bb/plugin-sdk/app";
import { cn } from "./cn.js";
import {
  LIMITS,
  type SubagentDetail,
  type SubagentToolCall,
} from "../types.js";
import { Duration } from "./Duration.js";
import { formatDuration } from "./format.js";

/*
 * Mirrors bb's thread timeline (apps/app/src/components/thread/timeline), which
 * the SDK does not export for a subagent: same row metrics, tones, wording,
 * glyphs and disclosure motion.
 */

const PAST_ROW_DIM = "opacity-40";
const NESTED_LINE =
  "relative my-1 pl-3 before:pointer-events-none before:absolute before:bottom-1 before:left-1.5 before:top-0 before:w-px before:bg-border-seam before:content-['']";

function Shine({ active, children }: { active: boolean; children: ReactNode }) {
  return <span className={cn(active && "bb-motion-shine")}>{children}</span>;
}

export function TimelineRow({
  icon,
  title,
  dim = false,
  open: controlledOpen,
  onOpenChange,
  trailing,
  children,
}: {
  icon?: string;
  title: ReactNode;
  dim?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Controls beside the header, outside its button. */
  trailing?: ReactNode;
  /** Row body; null for a row that does not expand. */
  children: ReactNode;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const expandable = children !== null;
  const open = expandable && (controlledOpen ?? ownOpen);
  const summary = (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1.5",
        dim && PAST_ROW_DIM,
      )}
    >
      {icon && (
        <BbIcon
          name={icon}
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden
        />
      )}
      <span className="inline-flex min-w-0 max-w-full items-baseline gap-1 overflow-hidden whitespace-nowrap text-sm leading-5">
        {title}
      </span>
    </span>
  );
  const headerClass =
    "flex min-w-0 max-w-full flex-1 items-center justify-start gap-1 overflow-hidden text-left text-sm leading-5";

  return (
    <div className="w-full">
      <div className="flex items-center gap-2">
        {expandable ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => {
              setOwnOpen(!open);
              onOpenChange?.(!open);
            }}
            className={cn(
              headerClass,
              "group/toggle cursor-pointer transition-colors",
              open
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground focus-visible:text-foreground",
            )}
          >
            {summary}
            <BbIcon
              name="ChevronRight"
              aria-hidden
              className={cn(
                "size-3 shrink-0 text-subtle-foreground transition-[opacity,rotate] duration-200 ease-out",
                open
                  ? "rotate-90"
                  : "opacity-0 group-hover/toggle:opacity-100 group-focus-visible/toggle:opacity-100 [@media(hover:none)]:opacity-100",
              )}
            />
          </button>
        ) : (
          <div className={cn(headerClass, "text-muted-foreground")}>{summary}</div>
        )}
        {trailing}
      </div>
      {open && <div className="pb-1 pt-0.5">{children}</div>}
    </div>
  );
}

const TOOL_ROWS: Record<string, { icon: string; running: string; done: string }> = {
  commandExecution: { icon: "Terminal", running: "Running", done: "Ran" },
  fileRead: { icon: "FileText", running: "Reading", done: "Read" },
  fileChange: { icon: "EditFile", running: "Editing", done: "Edited" },
  search: { icon: "Search", running: "Searching", done: "Searched" },
  webSearch: {
    icon: "Globe",
    running: "Running web search:",
    done: "Ran web search:",
  },
  webFetch: { icon: "Browser", running: "Fetching:", done: "Fetched:" },
};

function ToolRow({ toolCall }: { toolCall: SubagentToolCall }) {
  const native = TOOL_ROWS[toolCall.name];
  const isCommand = toolCall.name === "commandExecution";
  const running = toolCall.status === "running";
  const failed = toolCall.status === "failed";
  const duration = formatDuration(toolCall.durationMs);
  const output = toolCall.outputPreview?.trim() ? toolCall.outputPreview : null;
  const exitCode = toolCall.exitCode ?? null;
  const verb = running
    ? (native?.running ?? "Running tool:")
    : (native?.done ?? "Ran tool");

  return (
    <TimelineRow
      icon={native?.icon ?? "Toolbox"}
      dim={!running}
      title={
        <>
          <span className="shrink-0">
            <Shine active={running}>{verb}</Shine>
          </span>{" "}
          {!native && (
            <span className="shrink-0 font-medium">{toolCall.name}</span>
          )}
          <span
            className="min-w-0 overflow-hidden text-ellipsis whitespace-pre font-medium"
            title={toolCall.summary}
          >
            {toolCall.summary.replace(/\s+/gu, " ")}
          </span>
          {duration && toolCall.durationMs! >= 1000 && (
            <span className="shrink-0 tabular-nums">{duration}</span>
          )}
          {failed && (
            <span className="shrink-0 font-mono text-xs text-destructive-text">
              error
            </span>
          )}
        </>
      }
    >
      {!output && !isCommand ? null : (
        <div className="overflow-hidden rounded-lg border border-border bg-card px-4 py-3 font-mono text-xs leading-tight text-foreground">
          <div className="opacity-70">
            <div className="max-h-[288px] overflow-auto whitespace-pre-wrap break-words">
              {isCommand ? `$ ${toolCall.summary}` : toolCall.summary}
            </div>
            {output && (
              <pre className="mt-1.5 max-h-[288px] overflow-auto whitespace-pre font-mono leading-tight text-muted-foreground">
                {output}
              </pre>
            )}
            {exitCode !== null && (
              <div className="mt-1.5 text-muted-foreground">
                exit code {exitCode}
              </div>
            )}
          </div>
        </div>
      )}
    </TimelineRow>
  );
}

/** Steps as a finished or live turn: "Worked for 26m 36s", folded once done. */
export function ActivityTimeline({
  detail,
  autoExpandThinking,
  hiddenText,
}: {
  detail: SubagentDetail;
  /** The setting: "latest", "all", or closed for anything else. */
  autoExpandThinking: unknown;
  /** Message shown elsewhere as the final output. */
  hiddenText: string | null;
}) {
  const { summary, steps } = detail;
  const running = summary.status === "running";
  const [override, setOverride] = useState<boolean | null>(null);
  const [allThoughts, setAllThoughts] = useState<boolean | null>(null);
  const [thoughts, setThoughts] = useState<Record<number, boolean>>({});
  const open = override ?? running;
  const duration = formatDuration(
    summary.durationMs,
    summary.startedAt,
    summary.status,
  );
  const lastThought = steps.filter((step) => step.thinking !== null).at(-1)?.index;
  const thoughtOpen = (index: number): boolean =>
    thoughts[index] ??
    allThoughts ??
    (autoExpandThinking === "all" ||
      (autoExpandThinking === "latest" && index === lastThought));

  return (
    <TimelineRow
      open={open}
      onOpenChange={setOverride}
      title={
        <span className={cn(!running && "text-subtle-foreground")}>
          <Shine active={running}>
            {running ? "Working" : duration ? "Worked for" : "Worked"}
          </Shine>{" "}
          <span className="tabular-nums">
            <Duration of={summary} />
          </span>
        </span>
      }
      trailing={
        open && lastThought !== undefined ? (
          <button
            type="button"
            onClick={() => {
              setAllThoughts(allThoughts !== true);
              setThoughts({});
            }}
            className="shrink-0 text-xs text-subtle-foreground hover:text-foreground"
          >
            {allThoughts === true ? "Collapse thoughts" : "Expand thoughts"}
          </button>
        ) : undefined
      }
    >
      <div className={cn(NESTED_LINE, "flex flex-col gap-0.5")}>
        {summary.stepCount > LIMITS.maxSteps && (
          <p className="py-1 text-xs text-subtle-foreground">
            The last {steps.length} of {summary.stepCount} steps
          </p>
        )}
        {steps.map((step, position) => (
          <div
            key={`${step.turnIndex}-${step.index}`}
            className="flex flex-col gap-0.5"
          >
            {position > 0 &&
              step.turnIndex !== steps[position - 1]!.turnIndex && (
                <div className="flex items-center gap-2 py-1 text-xs text-subtle-foreground">
                  <span>Turn {step.turnIndex}</span>
                  <span className="h-px flex-1 bg-border-seam" />
                </div>
              )}
            {step.thinking && (
              <TimelineRow
                icon="AiBrain01"
                dim={step.status !== "running"}
                open={thoughtOpen(step.index)}
                onOpenChange={(next) =>
                  setThoughts((prev) => ({ ...prev, [step.index]: next }))
                }
                title={
                  <>
                    <Shine active={step.status === "running"}>
                      {step.status === "running" ? "Thinking…" : "Thought"}
                    </Shine>
                    {(step.thinkingMs ?? 0) >= 1000 && (
                      <span className="tabular-nums">
                        {formatDuration(step.thinkingMs!)}
                      </span>
                    )}
                  </>
                }
              >
                <div className="ms-1.5 max-h-80 overflow-auto border-l border-border-seam pl-3 text-sm text-muted-foreground">
                  <Markdown content={step.thinking} />
                </div>
              </TimelineRow>
            )}
            {step.toolCalls.map((toolCall) => (
              <ToolRow key={toolCall.id} toolCall={toolCall} />
            ))}
            {step.text && step.text !== hiddenText && (
              <div className="my-2 text-sm text-foreground">
                <Markdown content={step.text} />
              </div>
            )}
          </div>
        ))}
      </div>
    </TimelineRow>
  );
}
