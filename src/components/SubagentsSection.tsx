import type { ReactNode } from "react";
import {
  experimental_Icon as BbIcon,
  experimental_InfoSection as InfoSection,
} from "@get-bb/plugin-sdk/app";

// bb types the label as a string but draws it as plain content of the heading,
// which is the only place an icon can go before the text.
const LABEL = (
  <span className="inline-flex items-center gap-1.5 align-top">
    <BbIcon name="Bot" className="size-3.5 shrink-0" aria-hidden />
    Subagents
  </span>
) as unknown as string;

/** The heading the thread card and the Info tab share. */
export function SubagentsSection({
  count,
  trailing,
  children,
}: {
  count: number;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  return (
    <InfoSection label={LABEL} count={count} trailing={trailing}>
      {children}
    </InfoSection>
  );
}
