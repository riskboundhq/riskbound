import { cn } from "cn";
import type { Outcome } from "@/lib/types";

// The shape every small status pill shares: a dot and a word. Each badge
// adds its colours.
export const badgeBase =
  "inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-xs whitespace-nowrap";

const OUTCOME: Record<Outcome, { label: string; className: string; dot: string }> = {
  allow: {
    label: "Allowed",
    className: "border-emerald-500/20 bg-emerald-500/[0.07] text-emerald-300",
    dot: "bg-emerald-400",
  },
  ask_human: {
    label: "Ask a person",
    className: "border-amber-400/20 bg-amber-400/[0.07] text-amber-200",
    dot: "bg-amber-300",
  },
  dry_run: {
    label: "Dry run",
    className: "border-sky-400/20 bg-sky-400/[0.07] text-sky-200",
    dot: "bg-sky-300",
  },
  block: {
    label: "Blocked",
    className: "border-primary/30 bg-primary/[0.1] text-[#ff8098]",
    dot: "bg-primary",
  },
};

export function OutcomeBadge({ outcome }: { outcome: Outcome }) {
  const o = OUTCOME[outcome];
  return (
    <span className={cn(badgeBase, o.className)}>
      <span className={cn("size-1.5 rounded-full", o.dot)} aria-hidden />
      {o.label}
    </span>
  );
}

const STOPPED = new Set(["blocked", "rejected", "expired", "failed", "killed"]);
const WAITING = new Set(["pending_approval", "pending", "paused"]);

export function StatusBadge({ status }: { status: string }) {
  const className = STOPPED.has(status)
    ? "border-primary/25 text-[#ff8098]"
    : WAITING.has(status)
      ? "border-amber-400/25 text-amber-200"
      : "border-border text-muted-foreground";
  const label = status.replace(/_/g, " ");
  return (
    <span className={cn(badgeBase, className)}>
      {label.charAt(0).toUpperCase() + label.slice(1)}
    </span>
  );
}
