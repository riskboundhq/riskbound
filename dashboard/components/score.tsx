import { cn } from "cn";
import { badgeBase, TONE } from "@/components/badges";
import type { Band } from "@/lib/types";

const BAND: Record<Band, string> = {
  low: TONE.normal,
  medium: TONE.caution,
  high: TONE.stop,
};

const BAR: Record<Band, string> = {
  low: "bg-foreground/50",
  medium: "bg-[#e2c27d]/80",
  high: "bg-[#ef8597]",
};

const bandOf = (score: number): Band => (score < 34 ? "low" : score < 67 ? "medium" : "high");

// A score from 0 to 100, higher is riskier, or a plain "not enough data".
export function ScoreBadge({ score }: { score: number | null }) {
  if (score === null) {
    return <span className={cn(badgeBase, TONE.quiet)}>not enough data</span>;
  }
  const band = bandOf(score);
  return (
    <span className={cn(badgeBase, BAND[band])}>
      {score} · {band}
    </span>
  );
}

export function ScoreBar({ score }: { score: number | null }) {
  return (
    <div className="h-px w-full bg-border" aria-hidden>
      {score !== null && (
        <div
          className={cn("h-px", BAR[bandOf(score)])}
          style={{ width: `${Math.max(2, score)}%` }}
        />
      )}
    </div>
  );
}
