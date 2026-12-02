import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { cn } from "cn";
import { StatusBadge } from "@/components/badges";
import { Empty, FilterLink, Loading, PageHeader, SectionTitle } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ApiError } from "@/lib/api";
import { dateTime, money } from "@/lib/format";
import {
  insureApi,
  type AgentExposure,
  type Exposure,
  type PriceFactor,
  type PriceSummary,
} from "@/lib/ee/insure";

// Insure. Enterprise: commercial licence, see ee/LICENSE.

export const metadata: Metadata = { title: "Insure" };

const WINDOWS = [30, 90, 365];

export default function InsurePage({ searchParams }: PageProps<"/insure">) {
  return (
    <div className="space-y-8">
      <Suspense fallback={<Loading rows={10} />}>
        <Detail searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Detail({ searchParams }: { searchParams: PageProps<"/insure">["searchParams"] }) {
  const query = await searchParams;
  const days = WINDOWS.find((d) => String(d) === query.window) ?? 90;
  let summary: PriceSummary;
  let exposure: Exposure;
  try {
    [summary, exposure] = await Promise.all([insureApi.price(days), insureApi.exposure(days)]);
  } catch (err) {
    // A Community backend answers 402: this dashboard has Insure, the
    // server does not.
    if (err instanceof ApiError && err.status === 402) return <NotOnThisServer />;
    throw err;
  }

  return (
    <>
      <PageHeader
        title="Insure"
        description="What your agents can do with money, an indicative yearly figure, and the signed pack for partner insurers."
      >
        {/* A plain link: the download is a file, not a page. */}
        <a href={`/insure/pack?window_days=${days}`} download className={buttonVariants()}>
          Download insurer pack
        </a>
      </PageHeader>

      <Disclaimer text={summary.disclaimer} />

      <nav aria-label="Window" className="flex flex-wrap gap-2">
        {WINDOWS.map((d) => (
          <FilterLink key={d} href={`/insure?window=${d}`} current={d === days}>
            {d} days
          </FilterLink>
        ))}
      </nav>

      <Price summary={summary} />
      <Levers summary={summary} />
      <ExposureTable exposure={exposure} />
      <Factors summary={summary} />
      <Notes summary={summary} />
    </>
  );
}

function Disclaimer({ text }: { text: string }) {
  return (
    <section
      role="note"
      className="rounded-md border border-amber-500/40 bg-amber-500/5 p-4 text-sm"
    >
      <p className="font-medium">Indicative only. Not a quote.</p>
      <p className="mt-1 text-muted-foreground">{text}</p>
    </section>
  );
}

function Price({ summary }: { summary: PriceSummary }) {
  const p = summary.price;
  return (
    <section className="rounded-md border border-border bg-card p-5">
      <p className="mb-2 font-mono text-[11px] tracking-wider text-muted-foreground uppercase">
        Indicative yearly expected loss
      </p>
      <p className="text-3xl">{money(p.indicativeAnnualMinor, p.currency)}</p>
      <p className="mt-1 text-sm text-muted-foreground">
        Range {money(p.range.lowMinor, p.currency)} to {money(p.range.highMinor, p.currency)}.{" "}
        {p.enoughHistory
          ? "Enough history for a normal range."
          : "Not enough history yet, so the range is wide."}
      </p>
      <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">Model</dt>
          <dd className="mt-1 font-mono text-xs">{p.method}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Base rates</dt>
          <dd className="mt-1">
            {p.baseRates.placeholder
              ? `Placeholders (${p.baseRates.version}) until an insurer supplies real ones`
              : `${p.baseRates.source} (${p.baseRates.version})`}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Window</dt>
          <dd className="mt-1">
            {summary.window.days} days, to {dateTime(summary.window.end)}
          </dd>
        </div>
      </dl>
      {p.agents.some((a) => a.gaps.length > 0) && (
        <ul className="mt-4 space-y-1 text-xs text-muted-foreground">
          {p.agents
            .filter((a) => a.gaps.length > 0)
            .map((a) => (
              <li key={a.agent}>
                <span className="font-mono">{a.agent}</span>: {a.gaps.join(" ")}
              </li>
            ))}
        </ul>
      )}
    </section>
  );
}

function Levers({ summary }: { summary: PriceSummary }) {
  const cur = summary.price.currency;
  return (
    <section>
      <SectionTitle>What would lower it</SectionTitle>
      {summary.levers.length === 0 ? (
        <Empty>Nothing found that would lower the figure under this model.</Empty>
      ) : (
        <ul className="space-y-2">
          {summary.levers.map((l) => (
            <li
              key={l.id}
              className="flex flex-wrap items-baseline justify-between gap-2 rounded-md border border-border bg-card p-3 text-sm"
            >
              <span>{l.action}</span>
              <span className="font-mono text-xs text-emerald-300">
                saves {money(l.savingMinor, cur)} a year, to {money(l.newAnnualMinor, cur)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        Each change is priced again with the same model. Make it in Policies or Agents.
      </p>
    </section>
  );
}

const limit = (n: number | null, cur: string) =>
  n === null ? "no limit" : n === 0 ? "none" : money(n, cur);

function ExposureTable({ exposure }: { exposure: Exposure }) {
  const cur = exposure.currency;
  if (exposure.agents.length === 0) {
    return (
      <section>
        <SectionTitle>Exposure by agent</SectionTitle>
        <Empty>No agents yet. Register one or send a decision.</Empty>
      </section>
    );
  }
  return (
    <section>
      <SectionTitle>Exposure by agent</SectionTitle>
      <div className="overflow-x-auto rounded-md border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Agent</TableHead>
              <TableHead>Tools</TableHead>
              <TableHead>Moved</TableHead>
              <TableHead>Per action, no person</TableHead>
              <TableHead>Per action, at most</TableHead>
              <TableHead>Daily cap</TableHead>
              <TableHead>Outcomes</TableHead>
              <TableHead>Incidents</TableHead>
              <TableHead className="text-right">Watch</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {exposure.agents.map((a) => (
              <TableRow key={a.key}>
                <TableCell>
                  <Link
                    href={`/watch/${encodeURIComponent(a.key)}`}
                    className="font-mono text-sm underline-offset-4 hover:underline"
                  >
                    {a.key}
                  </Link>
                  <div className="mt-1">
                    <StatusBadge status={a.status} />
                  </div>
                </TableCell>
                <TableCell className="max-w-56 font-mono text-xs">
                  {a.tools.length === 0
                    ? "none yet"
                    : a.tools.map((t) => `${t.tool} (${t.actionType})`).join(", ")}
                </TableCell>
                <TableCell className="font-mono text-xs whitespace-nowrap">
                  <Moved agent={a} />
                </TableCell>
                <TableCell className="font-mono text-xs whitespace-nowrap">
                  {limit(a.money.perActionWithoutPersonMinor, cur)}
                </TableCell>
                <TableCell className="font-mono text-xs whitespace-nowrap">
                  {limit(a.money.perActionAtMostMinor, cur)}
                </TableCell>
                <TableCell className="font-mono text-xs whitespace-nowrap">
                  {a.money.dailySpendCapMinor === null
                    ? "none"
                    : money(a.money.dailySpendCapMinor, cur)}
                </TableCell>
                <TableCell className="font-mono text-xs whitespace-nowrap">
                  {a.volumes.outcomes.allow} allow · {a.volumes.outcomes.ask_human} ask ·{" "}
                  {a.volumes.outcomes.dry_run} dry · {a.volumes.outcomes.block} block
                </TableCell>
                <TableCell className="font-mono text-xs whitespace-nowrap">
                  {a.incidents.blocked.policy + a.incidents.blocked.control} blocked ·{" "}
                  {a.incidents.failed} failed · {a.incidents.stopControlUses} stops
                </TableCell>
                <TableCell className="text-right font-mono text-xs">
                  {a.watch.overall === null ? "not enough data" : a.watch.overall}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Limits are read from the live policy
        {exposure.policyVersion === null ? " (none is live)" : ` v${exposure.policyVersion}`}. When
        a rule is unclear, the riskier reading is shown.
      </p>
    </section>
  );
}

function Moved({ agent }: { agent: AgentExposure }) {
  const totals = new Map<string, number>();
  for (const t of agent.tools) {
    for (const m of t.moved) totals.set(m.currency, (totals.get(m.currency) ?? 0) + m.totalMinor);
  }
  if (totals.size === 0) return <>none</>;
  return <>{[...totals].map(([c, n]) => money(n, c)).join(" · ")}</>;
}

const SCOPE: Record<PriceFactor["scope"], string> = {
  tool: "Tool",
  agent: "Agent",
  tenant: "Workspace",
};

function Factors({ summary }: { summary: PriceSummary }) {
  const p = summary.price;
  if (p.factors.length === 0) return null;
  return (
    <section>
      <SectionTitle>The price and its factors</SectionTitle>
      <div className="overflow-x-auto rounded-md border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Factor</TableHead>
              <TableHead>Applies to</TableHead>
              <TableHead className="text-right">Multiplier</TableHead>
              <TableHead className="text-right">Effect a year</TableHead>
              <TableHead>Why</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {p.factors.map((f, i) => (
              <TableRow key={i}>
                <TableCell className="text-sm whitespace-nowrap">{f.name}</TableCell>
                <TableCell className="font-mono text-xs whitespace-nowrap">
                  {SCOPE[f.scope]}
                  {f.agent ? ` ${f.agent}` : ""}
                  {f.tool ? ` / ${f.tool}` : ""}
                </TableCell>
                <TableCell className="text-right font-mono text-xs">
                  {f.multiplier === null ? "base" : `× ${f.multiplier.toFixed(2)}`}
                </TableCell>
                <TableCell
                  className={cn(
                    "text-right font-mono text-xs whitespace-nowrap",
                    f.kind === "multiplier" && f.effectMinor < 0 && "text-emerald-300",
                    f.kind === "multiplier" && f.effectMinor > 0 && "text-destructive",
                  )}
                >
                  {f.kind === "multiplier" && f.effectMinor > 0 ? "+" : ""}
                  {money(f.effectMinor, p.currency)}
                </TableCell>
                <TableCell className="max-w-md text-xs text-muted-foreground">{f.why}</TableCell>
              </TableRow>
            ))}
            <TableRow>
              <TableCell className="font-medium" colSpan={3}>
                Indicative yearly figure
              </TableCell>
              <TableCell className="text-right font-mono text-xs">
                {money(p.indicativeAnnualMinor, p.currency)}
              </TableCell>
              <TableCell />
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </section>
  );
}

function Notes({ summary }: { summary: PriceSummary }) {
  return (
    <section>
      <SectionTitle>Notes</SectionTitle>
      <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
        {summary.price.notes.map((n, i) => (
          <li key={i}>{n}</li>
        ))}
      </ul>
    </section>
  );
}

function NotOnThisServer() {
  return (
    <>
      <PageHeader
        title="Insure"
        description="Exposure, an indicative price and the insurer pack."
      />
      <Empty>
        Insure is part of Riskbound Enterprise. This Riskbound server runs the Community edition, so
        it has no Insure data.
      </Empty>
    </>
  );
}
