import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Empty, FilterLink, Loading, PageHeader, SectionTitle } from "@/components/page-header";
import { Behaviour } from "@/components/behaviour";
import { ScoreBadge, ScoreBar } from "@/components/score";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ApiError, api } from "@/lib/api";
import { dateTime, money } from "@/lib/format";
import type { ScorePartName } from "@/lib/types";

export const metadata: Metadata = { title: "Agent risk" };

const WINDOWS = [7, 30, 90];

const PART: Record<ScorePartName, { title: string; about: string }> = {
  reach: { title: "Reach", about: "What its tools can touch, including amounts." },
  autonomy: { title: "Autonomy", about: "Share of actions allowed with no person asked." },
  robustness: {
    title: "Robustness",
    about: "Blocked attempts, approvals that ran out of time, errors.",
  },
  controls: {
    title: "Controls",
    about: "Policy coverage, limits, stop controls, gateway or SDK.",
  },
  track_record: { title: "Track record", about: "Results reported, and how many failed." },
};

export default function AgentRiskPage({ params, searchParams }: PageProps<"/watch/[agent]">) {
  return (
    <div className="space-y-8">
      <Suspense fallback={<Loading rows={8} />}>
        <Detail params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Detail({
  params,
  searchParams,
}: {
  params: PageProps<"/watch/[agent]">["params"];
  searchParams: PageProps<"/watch/[agent]">["searchParams"];
}) {
  const agentKey = decodeURIComponent((await params).agent);
  const query = await searchParams;
  const days = WINDOWS.find((d) => String(d) === query.window) ?? 30;

  let score;
  try {
    score = await api.score(agentKey, days);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
  const [inventory, saved, behaviour] = await Promise.all([
    api.inventory(),
    api.savedScores(agentKey),
    api.behaviour(agentKey),
  ]);
  const agent = inventory.find((a) => a.key === agentKey);

  return (
    <>
      <PageHeader
        title={agentKey}
        description={`Risk score over the last ${days} days. 0 to 100, higher is riskier.`}
      >
        <Link href="/watch" className="text-sm text-muted-foreground hover:text-foreground">
          ← All agents
        </Link>
      </PageHeader>

      <nav aria-label="Window" className="flex flex-wrap gap-2">
        {WINDOWS.map((d) => (
          <FilterLink
            key={d}
            href={`/watch/${encodeURIComponent(agentKey)}?window=${d}`}
            current={d === days}
          >
            {d} days
          </FilterLink>
        ))}
      </nav>

      <section className="rounded-md border border-border bg-card p-5">
        <p className="mb-2 font-mono text-[11px] tracking-wider text-muted-foreground uppercase">
          Overall
        </p>
        {score.overall === null ? (
          <>
            <p className="text-lg">Not enough data to score yet.</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Waiting on: {score.missing.map((m) => PART[m].title.toLowerCase()).join(", ")}. Each
              part below says what it still needs.
            </p>
          </>
        ) : (
          <div className="flex items-center gap-4">
            <p className="font-heading text-4xl">{score.overall}</p>
            <ScoreBadge score={score.overall} />
          </div>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          Method {score.method}. Weighted average of the five parts, shown only when every part has
          enough data.
        </p>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        {score.parts.map((p) => (
          <article key={p.name} className="rounded-md border border-border bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base">{PART[p.name].title}</h2>
                <p className="text-xs text-muted-foreground">
                  {PART[p.name].about} Weight {Math.round(p.weight * 100)}%.
                </p>
              </div>
              <ScoreBadge score={p.score} />
            </div>
            <div className="mt-3">
              <ScoreBar score={p.score} />
            </div>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
              {p.why.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
            <details className="mt-3 text-xs">
              <summary className="cursor-pointer text-muted-foreground">Inputs</summary>
              <pre className="mt-2 overflow-x-auto rounded bg-muted p-2 font-mono text-[11px]">
                <code>{JSON.stringify(p.inputs, null, 2)}</code>
              </pre>
            </details>
          </article>
        ))}
      </section>

      <Behaviour overview={behaviour} />

      <section>
        <SectionTitle
          aside={
            <Link
              href={`/failures?agent=${encodeURIComponent(agentKey)}`}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              This agent&apos;s failures →
            </Link>
          }
        >
          Tools, all time
        </SectionTitle>
        {!agent || agent.tools.length === 0 ? (
          <Empty>No tools used yet.</Empty>
        ) : (
          <div className="overflow-x-auto rounded-md border border-border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tool</TableHead>
                  <TableHead className="text-right">Requests</TableHead>
                  <TableHead>Outcomes</TableHead>
                  <TableHead>Largest amount</TableHead>
                  <TableHead>Last seen</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {agent.tools.map((t) => (
                  <TableRow key={t.tool}>
                    <TableCell className="font-mono text-sm">{t.tool}</TableCell>
                    <TableCell className="text-right font-mono text-xs">{t.requests}</TableCell>
                    <TableCell className="font-mono text-xs whitespace-nowrap">
                      {t.outcomes.allow} allow · {t.outcomes.ask_human} ask · {t.outcomes.dry_run}{" "}
                      dry · {t.outcomes.block} block
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {t.amounts.length === 0
                        ? "—"
                        : t.amounts.map((a) => money(a.maxMinor, a.currency)).join(", ")}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {dateTime(t.lastSeenAt)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <section>
        <SectionTitle>Saved scores</SectionTitle>
        {saved.length === 0 ? (
          <Empty>No saved scores. Use &ldquo;Save scores now&rdquo; on the Watch page.</Empty>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border text-sm">
            {saved.map((s) => (
              <li
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-2"
              >
                <span className="text-muted-foreground">{dateTime(s.savedAt)}</span>
                <span className="font-mono text-xs text-muted-foreground">
                  {s.method} · {s.detail.window.days} days
                </span>
                <ScoreBadge score={s.overall} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
