import { cn } from "cn";
import Link from "next/link";
import { badgeBase } from "@/components/badges";
import { Empty, SectionTitle } from "@/components/page-header";
import { dateTime } from "@/lib/format";
import type { Band, BehaviourOverview } from "@/lib/types";

// What the behaviour model has learned about one agent (ADR 0021): its
// normal, the recent actions that were unusual for it, and the policy
// changes people's answers suggest. It never decides; the policy does.

const MIN_DECISIONS = 20;

const BAND: Record<Band, string> = {
  low: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  medium: "border-amber-400/30 bg-amber-400/10 text-amber-200",
  high: "border-primary/40 bg-primary/15 text-destructive",
};

const pct = (share: number) => `${Math.round(share * 100)}%`;

export function Behaviour({ overview }: { overview: BehaviourOverview }) {
  const { profile, unusual, suggestions, agent } = overview;
  const tools = Object.entries(profile.tools).sort((a, b) => b[1].count - a[1].count);
  const learning = profile.learnedFrom < MIN_DECISIONS;

  return (
    <section className="space-y-6">
      <div>
        <SectionTitle>Behaviour</SectionTitle>
        <p className="text-sm text-muted-foreground">
          {learning
            ? `Still learning: ${profile.learnedFrom} of ${MIN_DECISIONS} accepted actions so far. Until then it adds nothing to decisions.`
            : `Learned from ${profile.learnedFrom} accepted actions in the last 30 days. A policy can act on what it notices through context.behaviour.`}
        </p>
      </div>

      {!learning && (
        <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
          <div className="space-y-3">
            {tools.map(([name, t]) => (
              <article key={name} className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="font-mono text-sm">{name}</h3>
                  <span className="text-xs text-muted-foreground">
                    {t.count} actions · {pct(t.share)}
                  </span>
                </div>
                <dl className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
                  {t.amount && (
                    <>
                      <dt className="text-muted-foreground">Usual amount</dt>
                      <dd className="font-mono">{t.amount.median}</dd>
                      <dt className="text-muted-foreground">Usual high (95%)</dt>
                      <dd className="font-mono">{t.amount.p95}</dd>
                      <dt className="text-muted-foreground">Largest</dt>
                      <dd className="font-mono">{t.amount.max}</dd>
                    </>
                  )}
                  {Object.entries(t.categories).map(([field, values]) => (
                    <div key={field} className="contents">
                      <dt className="text-muted-foreground">{field}</dt>
                      <dd className="font-mono">{values.join(", ")}</dd>
                    </div>
                  ))}
                  <dt className="text-muted-foreground">Fields</dt>
                  <dd className="font-mono">{t.fields.join(", ")}</dd>
                </dl>
              </article>
            ))}
          </div>
          <Hours hours={profile.hours} busyHour={profile.busyHour} />
        </div>
      )}

      <div>
        <SectionTitle>Unusual for this agent</SectionTitle>
        {unusual.length === 0 ? (
          <Empty>Nothing unusual in the last 30 days.</Empty>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {unusual.map((u) => (
              <li
                key={u.decisionId}
                className="flex flex-col gap-1 p-3 sm:flex-row sm:items-start sm:gap-4"
              >
                <div className="flex shrink-0 items-center gap-2 sm:w-64">
                  <span className={cn(badgeBase, BAND[u.band])}>
                    {u.score} · {u.band}
                  </span>
                  <span className="font-mono text-xs">{u.tool}</span>
                  <span className="text-xs text-muted-foreground">{u.outcome}</span>
                </div>
                <ul className="flex-1 space-y-0.5 text-sm">
                  {u.signals.map((s) => (
                    <li key={s.code}>{s.detail}</li>
                  ))}
                </ul>
                <span className="shrink-0 text-xs text-muted-foreground sm:text-right">
                  {u.count > 1 ? (
                    <>
                      <span className="text-foreground">×{u.count}</span> · {dateTime(u.firstAt)} to{" "}
                      {dateTime(u.at)}
                    </>
                  ) : (
                    dateTime(u.at)
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <SectionTitle>Suggested by people&apos;s answers</SectionTitle>
        {suggestions.length === 0 ? (
          <Empty>
            No suggestions yet. They appear when people give the same answer many times.
          </Empty>
        ) : (
          <div className="space-y-3">
            {suggestions.map((s) => (
              <article
                key={`${s.kind}:${s.tool}`}
                className="rounded-xl border border-border bg-card p-4"
              >
                <p className="text-sm">{s.summary}</p>
                <pre className="mt-3 overflow-x-auto rounded-lg bg-white/[0.03] p-3 font-mono text-[11px]">
                  <code>{s.cedar}</code>
                </pre>
                <Link
                  href={`/policies/new?${new URLSearchParams({ learned: agent, tool: s.tool, kind: s.kind })}`}
                  className="mt-3 inline-block text-sm text-primary hover:underline"
                >
                  Add to a draft of the live policy →
                </Link>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

// When the agent acts, by UTC hour. A bar per hour, tallest = busiest.
function Hours({ hours, busyHour }: { hours: number[]; busyHour: number }) {
  const top = Math.max(1, ...hours);
  return (
    <article className="rounded-xl border border-border bg-card p-4">
      <h3 className="text-sm">When it acts (UTC)</h3>
      <div className="mt-4 flex h-24 items-end gap-0.5" aria-hidden>
        {hours.map((n, h) => (
          <div
            key={h}
            className={cn("flex-1 rounded-sm", n === 0 ? "bg-muted" : "bg-primary/70")}
            style={{ height: `${Math.max(4, (n / top) * 100)}%` }}
          />
        ))}
      </div>
      <div className="mt-1 flex justify-between font-mono text-[10px] text-muted-foreground">
        <span>00</span>
        <span>12</span>
        <span>23</span>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">A busy hour: about {busyHour} actions.</p>
    </article>
  );
}
