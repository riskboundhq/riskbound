import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { OutcomeBadge } from "@/components/badges";
import { AddToIncident, IncidentStatus } from "@/components/incidents";
import { Loading, Notice, PageHeader, SectionTitle, Tile } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { api, requireSession } from "@/lib/api";
import { dateTime, money } from "@/lib/format";
import { can } from "@/lib/roles";
import type { IncidentItem } from "@/lib/types";

export const metadata: Metadata = { title: "Incident" };

export default function IncidentPage({ params }: PageProps<"/incidents/[id]">) {
  return (
    <Suspense fallback={<Loading />}>
      <Incident params={params} />
    </Suspense>
  );
}

const COST: Record<string, string> = {
  response: "Responding",
  remediation: "Putting it right",
  compensation: "Compensation",
  legal: "Legal",
  other: "Something else",
};

async function Incident({ params }: { params: PageProps<"/incidents/[id]">["params"] }) {
  const { role } = await requireSession();
  if (!can(role, "admin")) return <Notice>Incidents are for admins.</Notice>;
  const { id } = await params;
  const incident = await api.incident(id);
  if (!incident) notFound();
  const open = incident.status === "open";

  return (
    <div className="space-y-8">
      <PageHeader title={incident.title} description={incident.summary ?? "An incident."}>
        <a
          href={`/incidents/${incident.id}/pack`}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          Download the signed file
        </a>
      </PageHeader>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Tile label="Status">
          <p className="font-heading text-2xl font-light">{open ? "Open" : "Closed"}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Opened {dateTime(incident.openedAt)} by {incident.openedBy}
            {incident.closedAt ? `. Closed ${dateTime(incident.closedAt)}` : ""}
          </p>
        </Tile>
        {incident.totals.length === 0 ? (
          <Tile label="What it cost">
            <p className="text-sm text-muted-foreground">No loss or cost is recorded yet.</p>
          </Tile>
        ) : (
          incident.totals.map((t) => (
            <Tile key={t.currency} label={`What it cost, ${t.currency}`}>
              <p className="font-heading tabular text-2xl font-light">
                {money(t.lostMinor - t.recoveredMinor + t.costMinor, t.currency)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {money(t.lostMinor, t.currency)} lost, {money(t.recoveredMinor, t.currency)} got
                back, {money(t.costMinor, t.currency)} to deal with it
              </p>
            </Tile>
          ))
        )}
      </div>

      <section>
        <SectionTitle>What is in it, in the order it was added</SectionTitle>
        {incident.timeline.length === 0 ? (
          <Notice>Nothing has been added yet.</Notice>
        ) : (
          <ol
            className="grid gap-px overflow-hidden rounded-xl border border-border bg-border"
            data-testid="incident-timeline"
          >
            {incident.timeline.map((item) => (
              <li key={item.id} className="grid gap-1 bg-card p-4" data-kind={item.kind}>
                <p className="text-xs text-muted-foreground">
                  {dateTime(item.addedAt)} · {item.addedBy}
                </p>
                <Item item={item} />
              </li>
            ))}
          </ol>
        )}
        <p className="mt-3 max-w-3xl text-xs leading-relaxed text-muted-foreground">
          Decisions show what Riskbound&apos;s signed record says. Losses, costs and notes are your
          own account: nobody has checked them, and the file says so.
        </p>
      </section>

      {open && (
        <section>
          <SectionTitle>Add to it</SectionTitle>
          <AddToIncident id={incident.id} />
        </section>
      )}

      <section>
        <IncidentStatus id={incident.id} open={open} />
      </section>
    </div>
  );
}

function Item({ item }: { item: IncidentItem }) {
  if (item.kind === "decision") {
    const d = item.decision;
    if (!d) return <p className="text-sm">A decision that is no longer here.</p>;
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span>Decision</span>
        <span className="font-mono text-[13px]">{d.tool}</span>
        <span className="text-muted-foreground">by {d.agent}</span>
        <OutcomeBadge outcome={d.outcome} />
        {d.amountMinor !== null && <span>{money(d.amountMinor, d.currency)}</span>}
        <span className="text-xs text-muted-foreground">{dateTime(d.createdAt)}</span>
        <Link
          href="/decisions"
          className="text-xs text-muted-foreground underline underline-offset-4"
        >
          Decisions →
        </Link>
      </div>
    );
  }
  if (item.kind === "loss") {
    const l = item.loss;
    if (!l) return <p className="text-sm">A loss that is no longer here.</p>;
    return (
      <p className="text-sm">
        Loss: {money(l.amountMinor, l.currency)} lost, {money(l.recoveredMinor, l.currency)} got
        back <span className="text-muted-foreground">· {l.agent}</span>
      </p>
    );
  }
  if (item.kind === "cost" && item.cost) {
    return (
      <p className="text-sm">
        Cost: {money(item.cost.amountMinor, item.cost.currency)} for{" "}
        {(COST[item.cost.kind] ?? item.cost.kind).toLowerCase()}
        {item.cost.text ? <span className="text-muted-foreground"> · {item.cost.text}</span> : null}
      </p>
    );
  }
  return <p className="text-sm whitespace-pre-wrap">{item.text}</p>;
}
