import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { OpenIncident } from "@/components/incidents";
import { Empty, Loading, Notice, PageHeader, SectionTitle } from "@/components/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api, requireSession } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { can } from "@/lib/roles";

export const metadata: Metadata = { title: "Incidents" };

// Incidents (ADR 0050): when an agent's action goes wrong, the decisions
// involved, the losses, what it cost to put right and what people wrote
// down are kept together, and exported as one signed file.
export default function IncidentsPage({ searchParams }: PageProps<"/incidents">) {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Incidents"
        description="When an agent's action goes wrong: what was decided, what it cost and what was done about it, in one place and one file."
      />
      <Suspense fallback={<Loading />}>
        <Incidents searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Incidents({
  searchParams,
}: {
  searchParams: PageProps<"/incidents">["searchParams"];
}) {
  const { role } = await requireSession();
  if (!can(role, "admin")) return <Notice>Incidents are for admins.</Notice>;
  const rows = await api.incidents();
  if (rows === null) {
    return <Notice>This Riskbound server is older than this page. Update it first.</Notice>;
  }
  const { decision } = await searchParams;
  return (
    <>
      <section>
        <SectionTitle>Open and closed</SectionTitle>
        {rows.length === 0 ? (
          <Empty>No incident has been opened.</Empty>
        ) : (
          <Table data-testid="incidents">
            <TableHeader>
              <TableRow>
                <TableHead>Opened</TableHead>
                <TableHead>What went wrong</TableHead>
                <TableHead>Holds</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="tabular text-xs whitespace-nowrap text-muted-foreground">
                    {dateTime(r.openedAt)}
                  </TableCell>
                  <TableCell>
                    <Link href={`/incidents/${r.id}`} className="underline underline-offset-4">
                      {r.title}
                    </Link>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {r.decisions} decision{r.decisions === 1 ? "" : "s"} · {r.losses} loss
                    {r.losses === 1 ? "" : "es"} · {r.costs} cost{r.costs === 1 ? "" : "s"}
                  </TableCell>
                  <TableCell className="text-sm">
                    {r.status === "open" ? "Open" : "Closed"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
      <section>
        <SectionTitle>Open an incident</SectionTitle>
        <OpenIncident decision={typeof decision === "string" ? decision : undefined} />
      </section>
    </>
  );
}
