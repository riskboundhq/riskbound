import { cn } from "cn";
import type { Outcome } from "@/lib/types";

// Status is a word, not a pill. Colour is kept for what needs attention:
// a muted amber for waiting on a person, a muted red for stopped. Anything
// normal reads in the text colour; anything quiet in grey.
export const TONE = {
  quiet: "text-muted-foreground",
  normal: "text-foreground/90",
  caution: "text-[#e2c27d]",
  stop: "text-[#ef8597]",
  note: "text-[#a9c4d6]",
} as const;

export type Tone = keyof typeof TONE;

export const badgeBase = "inline-flex items-baseline text-[13px] whitespace-nowrap";

export function StatusText({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className={cn(badgeBase, TONE[tone])}>{children}</span>;
}

const OUTCOME: Record<Outcome, { label: string; tone: Tone }> = {
  allow: { label: "Allowed", tone: "normal" },
  ask_human: { label: "Ask a person", tone: "caution" },
  dry_run: { label: "Dry run", tone: "note" },
  block: { label: "Blocked", tone: "stop" },
};

export function OutcomeBadge({ outcome }: { outcome: Outcome }) {
  const o = OUTCOME[outcome];
  return <StatusText tone={o.tone}>{o.label}</StatusText>;
}

const STOPPED = new Set(["blocked", "rejected", "expired", "failed", "killed"]);
const WAITING = new Set(["pending_approval", "pending", "paused"]);

export function StatusBadge({ status }: { status: string }) {
  const tone: Tone = STOPPED.has(status) ? "stop" : WAITING.has(status) ? "caution" : "quiet";
  const label = status.replace(/_/g, " ");
  return <StatusText tone={tone}>{label.charAt(0).toUpperCase() + label.slice(1)}</StatusText>;
}
