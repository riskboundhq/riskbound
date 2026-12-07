import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { cn } from "cn";
import { FilterLink, Loading, PageHeader, SectionTitle, Tile } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { ControlBadge, CoverageBadge, Disclaimer, EvidenceBadge } from "@/components/standards";
import { ApiError, api } from "@/lib/api";
import { dateTime } from "@/lib/format";
import type { ControlEvidence, StandardsItem, StandardsReport } from "@/lib/types";

export const metadata: Metadata = { title: "Standards" };

const WINDOWS = [30, 90, 365];

export default function FrameworkPage(props: PageProps<"/standards/[framework]">) {
  return (
    <div className="space-y-6">
      <Suspense fallback={<Loading rows={10} />}>
        <Report {...props} />
      </Suspense>
    </div>
  );
}

async function Report({ params, searchParams }: PageProps<"/standards/[framework]">) {
  const [{ framework }, query] = await Promise.all([params, searchParams]);
  const days = WINDOWS.find((d) => String(d) === query.window) ?? 90;
  let report: StandardsReport;
  try {
    report = await api.standards(framework, days);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
  const f = report.framework;
  const controls = new Map(report.controls.map((c) => [c.control, c]));
  const groups = [...new Set(report.items.map((i) => i.group))];

  return (
    <>
      <PageHeader title={f.name} description={`${f.edition}. Mapping version ${f.catalogVersion}.`}>
        <div className="flex gap-2">
          <Link href="/standards" className={buttonVariants({ variant: "outline" })}>
            All frameworks
          </Link>
          {/* Plain links: each download is a file, not a page. */}
          <a
            href={`/standards/${f.id}/export?window=${days}`}
            download
            className={buttonVariants({ variant: "outline" })}
          >
            Download signed pack
          </a>
          <a
            href={`/standards/${f.id}/report?window=${days}`}
            download
            className={buttonVariants()}
          >
            Download report
          </a>
        </div>
      </PageHeader>

      <Disclaimer text={report.disclaimer} />

      <section className="space-y-2 text-sm">
        <p className="text-muted-foreground">{f.scope}</p>
        <p className="text-xs text-muted-foreground">
          Framework text:{" "}
          <a href={f.source} className="underline" target="_blank" rel="noreferrer">
            {f.source}
          </a>
        </p>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        {WINDOWS.map((d) => (
          <FilterLink key={d} href={`/standards/${f.id}?window=${d}`} current={d === days}>
            {d} days
          </FilterLink>
        ))}
        <span className="text-xs text-muted-foreground">
          Records from {dateTime(report.window.from)} to {dateTime(report.window.to)}.
        </span>
      </div>

      <section className="grid gap-4 md:grid-cols-3">
        <Stat label="Coverage">
          {report.summary.coverage.full} covered · {report.summary.coverage.partial} partly ·{" "}
          {report.summary.coverage.none} not covered
        </Stat>
        <Stat label="Records in the window">
          {report.summary.evidence.backed} shown · {report.summary.evidence.partly_backed} partly ·{" "}
          {report.summary.evidence.no_activity} none · {report.summary.evidence.failing} failing
        </Stat>
        <Stat label="Evidence log" bad={!report.evidenceLog.ok}>
          {report.evidenceLog.ok
            ? `Holds. ${report.evidenceLog.checked} events checked${report.evidenceLog.fullySigned ? ", all signed" : ""}.`
            : `Problem: ${report.evidenceLog.problem ?? "unknown"}. See Evidence.`}
        </Stat>
      </section>

      {groups.map((group) => (
        <section key={group}>
          <SectionTitle>{group}</SectionTitle>
          <div className="divide-y divide-border rounded-xl border border-border">
            {report.items
              .filter((i) => i.group === group)
              .map((item) => (
                <Item key={item.id} item={item} controls={controls} />
              ))}
          </div>
        </section>
      ))}
    </>
  );
}

function Stat({
  label,
  bad = false,
  children,
}: {
  label: string;
  bad?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Tile label={label}>
      <p className={cn("text-sm", bad && "text-destructive")}>{children}</p>
    </Tile>
  );
}

function Item({ item, controls }: { item: StandardsItem; controls: Map<string, ControlEvidence> }) {
  return (
    <details className="group">
      <summary className="flex cursor-pointer flex-wrap items-center gap-3 px-4 py-3 hover:bg-muted/40">
        <span className="w-36 shrink-0 font-mono text-xs text-muted-foreground">
          {item.ref ?? "no number"}
        </span>
        <span className="min-w-0 flex-1 text-sm">{item.title}</span>
        <CoverageBadge coverage={item.coverage} />
        <EvidenceBadge status={item.evidenceStatus} />
      </summary>
      <div className="space-y-4 border-t border-border bg-card/50 px-4 py-4 text-sm">
        <p>{item.why}</p>
        {item.gaps && (
          <p>
            <span className="text-muted-foreground">Still yours: </span>
            {item.gaps}
          </p>
        )}
        {item.unsure && (
          <p className="text-amber-200">
            <span className="text-muted-foreground">Unsure: </span>
            {item.unsure}
          </p>
        )}
        {item.controls.map((id) => {
          const c = controls.get(id);
          return c ? <Control key={id} control={c} /> : null;
        })}
      </div>
    </details>
  );
}

function Control({ control }: { control: ControlEvidence }) {
  return (
    <div className="rounded-xl border border-border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{control.name}</span>
        <ControlBadge status={control.status} />
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{control.what}</p>
      <p className="mt-2">{control.summary}</p>
      {control.figures.length > 0 && (
        <dl className="mt-2 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2 lg:grid-cols-3">
          {control.figures.map((fig) => (
            <div key={fig.label} className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{fig.label}</dt>
              <dd className="truncate font-mono">{show(fig.value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {control.samples.length > 0 && (
        <div className="mt-3">
          <p className="text-xs text-muted-foreground">
            Newest records, by event number in the signed log:
          </p>
          <ul className="mt-1 space-y-1 font-mono text-[11px]">
            {control.samples.map((s) => (
              <li key={s.seq} className="flex flex-wrap gap-x-3">
                <span>#{s.seq}</span>
                <span className="text-muted-foreground">{dateTime(s.created_at)}</span>
                <span>{s.type}</span>
                <span className="text-muted-foreground">{fields(s.fields)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function show(value: ControlEvidence["figures"][number]["value"]): string {
  if (value === null) return "none";
  if (typeof value === "boolean") return value ? "yes" : "no";
  return String(value);
}

function fields(f: Record<string, unknown>): string {
  return Object.entries(f)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(",") : String(v)}`)
    .join(" ");
}
