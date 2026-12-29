import { useEffect, useState } from "react";
import {
  experimental_Icon as BbIcon,
  experimental_copyToClipboard,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { cn } from "./cn.js";

/** A small text or icon button: a hand and a filled background under the pointer. */
export const QUIET_BUTTON =
  "inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs transition-colors duration-150 hover:bg-accent hover:text-foreground hover:duration-0";

/** bb's own copy button keeps its check mark this long. */
const COPIED_MS = 2_000;

export function CopyButton({
  text,
  what,
  labelled = false,
  className,
}: {
  text: string;
  /** What is copied, for the tooltip and the error. */
  what: string;
  /** Shows the word beside the icon. */
  labelled?: boolean;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    if (await experimental_copyToClipboard({ text })) setCopied(true);
    else toast.error(`Failed to copy ${what}`);
  };

  return (
    <button
      type="button"
      onClick={() => void copy()}
      title={`Copy ${what}`}
      aria-label={copied ? `Copied ${what}` : `Copy ${what}`}
      className={cn(QUIET_BUTTON, copied && "text-foreground", className)}
    >
      <BbIcon name={copied ? "Check" : "Copy"} className="size-3" />
      {labelled && <span>{copied ? "Copied" : "Copy"}</span>}
    </button>
  );
}
