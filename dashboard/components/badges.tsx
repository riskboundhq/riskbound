import { cn } from "cn";
import type { Outcome } from "@/lib/types";

// The shape every small status pill shares. Each badge adds its colours.
export const badgeBase =
  "inline-flex h-5 items-center rounded-full border px-2 font-mono text-[11px] whitespace-nowrap";

const OUTCOME: Record<Outcome, { label: string; className: string }> = {
  allow: { label: "allow", className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" },
  ask_human: {
    label: "ask a human",
    className: "border-amber-400/30 bg-amber-400/10 text-amber-200",
  },
  dry_run: { label: "dry run", className: "border-sky-400/30 bg-sky-400/10 text-sky-200" },
  block: { label: "block", className: "border-primary/40 bg-primary/15 text-destructive" },
};

export function OutcomeBadge({ outcome }: { outcome: Outcome }) {
  const o = OUTCOME[outcome];
  return <span className={cn(badgeBase, o.className)}>{o.label}</span>;
}

const STOPPED = new Set(["blocked", "rejected", "expired", "failed", "killed"]);
const WAITING = new Set(["pending_approval", "pending", "paused"]);

export function StatusBadge({ status }: { status: string }) {
  const className = STOPPED.has(status)
    ? "border-primary/40 text-destructive"
    : WAITING.has(status)
      ? "border-amber-400/30 text-amber-200"
      : "border-border text-muted-foreground";
  return <span className={cn(badgeBase, className)}>{status.replace(/_/g, " ")}</span>;
}
