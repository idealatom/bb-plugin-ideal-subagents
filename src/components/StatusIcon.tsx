import { experimental_Icon as BbIcon } from "@get-bb/plugin-sdk/app";
import { cn } from "@/lib/utils";
import type { SubagentStatus } from "../types.js";
import { formatStatusLabel } from "./format.js";

/** The one status glyph every surface draws for a subagent. */
export function StatusIcon({
  status,
  className,
}: {
  status: SubagentStatus;
  className?: string;
}) {
  const label = formatStatusLabel(status);
  if (status === "running") {
    // bb's own compositor-driven spin class; `animate-spin` repaints every frame.
    return (
      <span
        role="img"
        aria-label={label}
        className={cn(
          "bb-motion-spin inline-flex size-3.5 shrink-0 text-foreground",
          className,
        )}
      >
        <BbIcon name="Spinner" className="size-full" aria-hidden />
      </span>
    );
  }
  const glyph = {
    completed: { name: "CircleCheck", tone: "text-success" },
    failed: { name: "CircleX", tone: "text-destructive-text" },
    unknown: { name: "CircleQuestion", tone: "text-muted-foreground" },
  }[status];
  return (
    <BbIcon
      name={glyph.name}
      className={cn("size-3.5 shrink-0", glyph.tone, className)}
      aria-label={label}
    />
  );
}
