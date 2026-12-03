import { cn } from "cn";
import { badgeBase, TONE } from "@/components/badges";
import type { ControlStatus, Coverage, EvidenceStatus } from "@/lib/types";

const COVERAGE: Record<Coverage, { label: string; className: string }> = {
  full: { label: "covered", className: TONE.normal },
  partial: {
    label: "partly covered",
    className: TONE.caution,
  },
  none: { label: "not covered", className: TONE.quiet },
};

export function CoverageBadge({ coverage }: { coverage: Coverage }) {
  const c = COVERAGE[coverage];
  return <span className={cn(badgeBase, c.className)}>{c.label}</span>;
}

const EVIDENCE: Record<EvidenceStatus, { label: string; className: string }> = {
  backed: { label: "records show it", className: TONE.normal },
  partly_backed: { label: "records show part", className: TONE.caution },
  no_activity: { label: "no records in window", className: TONE.quiet },
  failing: { label: "check fails", className: TONE.stop },
  not_applicable: { label: "n/a", className: TONE.quiet },
};

export function EvidenceBadge({ status }: { status: EvidenceStatus }) {
  const e = EVIDENCE[status];
  return <span className={cn(badgeBase, e.className)}>{e.label}</span>;
}

const CONTROL: Record<ControlStatus, { label: string; className: string }> = {
  in_use: { label: "in use", className: TONE.normal },
  no_activity: { label: "no activity", className: TONE.quiet },
  off: { label: "off", className: TONE.quiet },
  failing: { label: "failing", className: TONE.stop },
};

export function ControlBadge({ status }: { status: ControlStatus }) {
  const c = CONTROL[status];
  return <span className={cn(badgeBase, c.className)}>{c.label}</span>;
}

// Shown on every Standards page. The backend's own words, so the page and
// the downloaded pack say the same thing.
export function Disclaimer({ text }: { text: string }) {
  return (
    <aside className="border-l-2 border-[#e2c27d]/50 py-1 pl-4 text-sm">
      <p className="font-medium text-[#e2c27d]">A mapping to help an audit. Not a certification.</p>
      <p className="mt-1 text-muted-foreground">{text}</p>
    </aside>
  );
}
