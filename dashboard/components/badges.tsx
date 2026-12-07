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

// A run's decisions in one line: "3 allow · 1 block", in the outcome's tone.
const COUNT: { outcome: Outcome; word: string }[] = [
  { outcome: "allow", word: "allow" },
  { outcome: "ask_human", word: "ask" },
  { outcome: "dry_run", word: "dry" },
  { outcome: "block", word: "block" },
];

export function OutcomeCountsText({ counts }: { counts: Partial<Record<Outcome, number>> }) {
  const shown = COUNT.filter((c) => (counts[c.outcome] ?? 0) > 0);
  if (shown.length === 0) return <StatusText tone="quiet">None</StatusText>;
  return (
    <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
      {shown.map((c, i) => (
        <span key={c.outcome} className="inline-flex items-baseline gap-1.5">
          {i > 0 && <span className="text-xs text-muted-foreground/60">·</span>}
          <StatusText tone={OUTCOME[c.outcome].tone}>
            {counts[c.outcome]} {c.word}
          </StatusText>
        </span>
      ))}
    </span>
  );
}

// How a run or one of its steps ended. "open" is a run still going.
// "abandoned" is a run the agent never ended, closed by Riskbound.
const RUN: Record<string, { label: string; tone: Tone }> = {
  open: { label: "Open", tone: "note" },
  ok: { label: "OK", tone: "quiet" },
  error: { label: "Error", tone: "stop" },
  abandoned: { label: "Not ended", tone: "caution" },
};

export function RunStatusBadge({ status }: { status: string }) {
  const r = RUN[status];
  if (!r) return <StatusBadge status={status} />;
  return <StatusText tone={r.tone}>{r.label}</StatusText>;
}
