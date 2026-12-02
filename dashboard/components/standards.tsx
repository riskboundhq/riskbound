import { cn } from "cn";
import { badgeBase } from "@/components/badges";
import type { ControlStatus, Coverage, EvidenceStatus } from "@/lib/types";

const COVERAGE: Record<Coverage, { label: string; className: string }> = {
  full: { label: "covered", className: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" },
  partial: {
    label: "partly covered",
    className: "border-amber-400/30 bg-amber-400/10 text-amber-200",
  },
  none: { label: "not covered", className: "border-border text-muted-foreground" },
};

export function CoverageBadge({ coverage }: { coverage: Coverage }) {
  const c = COVERAGE[coverage];
  return <span className={cn(badgeBase, c.className)}>{c.label}</span>;
}

const EVIDENCE: Record<EvidenceStatus, { label: string; className: string }> = {
  backed: { label: "records show it", className: "border-emerald-500/30 text-emerald-300" },
  partly_backed: { label: "records show part", className: "border-amber-400/30 text-amber-200" },
  no_activity: { label: "no records in window", className: "border-border text-muted-foreground" },
  failing: { label: "check fails", className: "border-primary/40 text-destructive" },
  not_applicable: { label: "n/a", className: "border-border text-muted-foreground" },
};

export function EvidenceBadge({ status }: { status: EvidenceStatus }) {
  const e = EVIDENCE[status];
  return <span className={cn(badgeBase, e.className)}>{e.label}</span>;
}

const CONTROL: Record<ControlStatus, { label: string; className: string }> = {
  in_use: { label: "in use", className: "border-emerald-500/30 text-emerald-300" },
  no_activity: { label: "no activity", className: "border-border text-muted-foreground" },
  off: { label: "off", className: "border-border text-muted-foreground" },
  failing: { label: "failing", className: "border-primary/40 text-destructive" },
};

export function ControlBadge({ status }: { status: ControlStatus }) {
  const c = CONTROL[status];
  return <span className={cn(badgeBase, c.className)}>{c.label}</span>;
}

// Shown on every Standards page. The backend's own words, so the page and
// the downloaded pack say the same thing.
export function Disclaimer({ text }: { text: string }) {
  return (
    <aside className="rounded-md border border-amber-400/30 bg-amber-400/5 p-4 text-sm">
      <p className="font-medium text-amber-200">A mapping to help an audit. Not a certification.</p>
      <p className="mt-1 text-muted-foreground">{text}</p>
    </aside>
  );
}
