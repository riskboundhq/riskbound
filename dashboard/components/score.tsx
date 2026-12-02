import { cn } from "cn";
import { badgeBase } from "@/components/badges";
import type { Band } from "@/lib/types";

const BAND: Record<Band, string> = {
  low: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  medium: "border-amber-400/30 bg-amber-400/10 text-amber-200",
  high: "border-primary/40 bg-primary/15 text-destructive",
};

const BAR: Record<Band, string> = {
  low: "bg-emerald-400/70",
  medium: "bg-amber-300/70",
  high: "bg-primary",
};

const bandOf = (score: number): Band => (score < 34 ? "low" : score < 67 ? "medium" : "high");

// A score from 0 to 100, higher is riskier, or a plain "not enough data".
export function ScoreBadge({ score }: { score: number | null }) {
  if (score === null) {
    return (
      <span className={cn(badgeBase, "border-dashed border-border text-muted-foreground")}>
        not enough data
      </span>
    );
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
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
      {score !== null && (
        <div
          className={cn("h-full rounded-full", BAR[bandOf(score)])}
          style={{ width: `${Math.max(2, score)}%` }}
        />
      )}
    </div>
  );
}
