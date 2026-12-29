import { useEffect, useMemo, useState } from "react";
import {
  Markdown,
  experimental_Icon as BbIcon,
  experimental_saveFile,
  experimental_useAppPanel,
  type ExperimentalThreadTabProps,
  type JsonValue,
} from "@get-bb/plugin-sdk/app";
import { cn } from "./cn.js";
import { CopyButton, QUIET_BUTTON } from "./CopyButton.js";
import {
  SUBAGENTS_TAB_REF,
  TASK_PROMPT_TAB_REF,
  parseTaskPromptTabParams,
} from "./format.js";
import { TimelineRow } from "./ActivityTimeline.js";
import { useSubagentDetail, useSubagentsList } from "./useSubagents.js";

export function makePromptFilename(
  title: string,
  section: "prompt" | "output" = "prompt",
  turn = 1,
): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const number = turn > 1 ? `-${turn}` : "";
  return `${slug || "task"}-${section}${number}.md`;
}

/**
 * bb's Markdown joins the lines of a paragraph and draws a formula between the
 * `$` of two shell variables. A prompt keeps both as written; code already does.
 */
export function promptMarkdown(prompt: string): string {
  return prompt.replace(/(`+|~~~+)[^]*?\1|\\.|\$|\n/g, (part) =>
    part === "$" ? "\\$" : part === "\n" ? "  \n" : part,
  );
}

export function TaskPromptSection({
  subagentId,
  title,
  turn,
  prompt,
}: {
  subagentId: string;
  title: string;
  turn: number;
  prompt: string;
}) {
  const panel = experimental_useAppPanel();
  const [open, setOpen] = useState(false);
  const [viewMode, setViewMode] = useState<"preview" | "raw">("preview");

  const handleOpenTab = () => {
    panel.openTab({
      tab: TASK_PROMPT_TAB_REF,
      params: { subagentId, title, turn },
      title: makePromptFilename(title, "prompt", turn),
    });
  };

  return (
    <TimelineRow
      icon="FileText"
      title={turn === 1 ? "Task prompt" : "Follow-up prompt"}
      open={open}
      onOpenChange={setOpen}
      trailing={
        <span className="flex shrink-0 items-center gap-0.5 text-subtle-foreground">
          {open && (
            <>
              <button
                type="button"
                onClick={() =>
                  setViewMode((m) => (m === "preview" ? "raw" : "preview"))
                }
                title={
                  viewMode === "preview"
                    ? "Show raw prompt text"
                    : "Show rendered Markdown"
                }
                className={QUIET_BUTTON}
              >
                {viewMode === "preview" ? "Raw" : "MD"}
              </button>
              <CopyButton text={prompt} what="task prompt" />
            </>
          )}
          <button
            type="button"
            onClick={handleOpenTab}
            title="Open Task prompt in new tab"
            aria-label="Open Task prompt in new tab"
            className={QUIET_BUTTON}
          >
            <span>.md</span>
            <BbIcon name="ArrowUpRight" className="size-3" />
          </button>
        </span>
      }
    >
      <div className="ms-1.5 max-h-80 overflow-y-auto border-l border-border-seam pl-3 text-sm text-muted-foreground">
        {viewMode === "preview" ? (
          <Markdown content={promptMarkdown(prompt)} />
        ) : (
          <pre className="font-mono text-xs whitespace-pre-wrap break-words">
            {prompt}
          </pre>
        )}
      </div>
    </TimelineRow>
  );
}

export function TaskPromptTab({
  threadId,
  params,
}: ExperimentalThreadTabProps & { params: JsonValue | null }) {
  const panel = experimental_useAppPanel();
  const parsed = useMemo(() => parseTaskPromptTabParams(params), [params]);

  // Fallback to first subagent when opened directly from the panel launcher without params
  const { data: listData } = useSubagentsList(threadId, !parsed);
  const subagentId = parsed?.subagentId ?? listData?.subagents[0]?.id ?? null;

  const {
    data: detailData,
    isLoading,
    error,
    refetch,
  } = useSubagentDetail(threadId, subagentId, Boolean(subagentId));

  const [viewMode, setViewMode] = useState<"preview" | "raw">("preview");

  useEffect(() => {
    setViewMode("preview");
  }, [threadId, subagentId]);

  const detail = detailData?.detail ?? null;
  const section: "prompt" | "output" = parsed?.section === "output" ? "output" : "prompt";
  const resolvedTitle =
    detail?.summary.title ||
    parsed?.title ||
    (section === "output" ? "Final output" : "Task prompt");
  const turnIndex = parsed?.turn ?? 1;
  const filename = useMemo(
    () => makePromptFilename(resolvedTitle, section, turnIndex),
    [resolvedTitle, section, turnIndex],
  );
  const turn = detail?.turns.find(({ index }) => index === turnIndex);
  const content = (section === "output" ? turn?.finalOutput : turn?.prompt) ?? null;
  const label = section === "output" ? "final output" : "task prompt";

  const handleOpenSubagent = () => {
    if (!subagentId) return;
    panel.openTab({
      tab: SUBAGENTS_TAB_REF,
      target: { subagentId },
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      {/* Compact file-preview style header */}
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <BbIcon
            name="FileText"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span
            className="truncate font-mono text-xs font-medium text-foreground"
            title={filename}
          >
            {filename}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {content && (
            <>
              <div
                role="group"
                aria-label="Prompt view mode"
                className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5 text-[11px]"
              >
                <button
                  type="button"
                  onClick={() => setViewMode("preview")}
                  aria-pressed={viewMode === "preview"}
                  className={cn(
                    "inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors",
                    viewMode === "preview"
                      ? "bg-background font-medium text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <BbIcon name="Eye" className="size-3" />
                  <span>Preview</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("raw")}
                  aria-pressed={viewMode === "raw"}
                  className={cn(
                    "inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors",
                    viewMode === "raw"
                      ? "bg-background font-medium text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <BbIcon name="Code" className="size-3" />
                  <span>Raw</span>
                </button>
              </div>

              <CopyButton
                text={content}
                what={label}
                className="border border-border p-1.5 text-muted-foreground"
              />

              <button
                type="button"
                onClick={() => {
                  const type = "text/markdown;charset=utf-8";
                  void experimental_saveFile({
                    fileName: filename,
                    blob: new Blob([content], { type }),
                  });
                }}
                title="Download .md"
                aria-label="Download .md"
                className="inline-flex items-center justify-center rounded-md border border-border p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <BbIcon name="Download" className="size-3.5" />
              </button>
            </>
          )}

          {subagentId && (
            <button
              type="button"
              onClick={handleOpenSubagent}
              title={`Back to ${resolvedTitle}`}
              aria-label={`Back to ${resolvedTitle}`}
              className="inline-flex items-center justify-center rounded-md border border-border p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <BbIcon name="Bot" className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Full-height scrollable document body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {error && !detail && (
          <div className="flex flex-col items-center justify-center gap-2 py-8 text-center text-xs text-muted-foreground">
            <BbIcon name="AlertCircle" className="size-4 text-destructive" />
            <p>Could not load {label}: {error}</p>
            <button
              type="button"
              onClick={refetch}
              className="rounded-md border border-border bg-secondary px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
            >
              Retry
            </button>
          </div>
        )}

        {isLoading && !detail && (
          <div className="py-8 text-center text-xs text-muted-foreground">
            Loading {label}…
          </div>
        )}

        {!isLoading && !error && !content && (
          <div className="py-8 text-center text-xs text-muted-foreground">
            No {label} available for this subagent.
          </div>
        )}

        {content &&
          (viewMode === "preview" ? (
            <div className="text-xs leading-relaxed text-foreground">
              <Markdown
                content={section === "prompt" ? promptMarkdown(content) : content}
              />
            </div>
          ) : (
            <pre className="font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
              {content}
            </pre>
          ))}
      </div>
    </div>
  );
}
