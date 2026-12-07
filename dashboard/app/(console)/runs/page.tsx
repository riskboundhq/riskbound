import type { Metadata } from "next";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { OutcomeCountsText, RunStatusBadge, StatusText } from "@/components/badges";
import { Empty, Loading, PageHeader, SectionTitle } from "@/components/page-header";
import { TraceSettingsControl } from "@/components/trace-settings";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api, requireSession } from "@/lib/api";
import { dateTime, duration } from "@/lib/format";
import { can } from "@/lib/roles";
import type { RunRow, TraceSettings } from "@/lib/types";

export const metadata: Metadata = { title: "Runs" };

const PAGE_SIZE = 50;

export default function RunsPage({ searchParams }: PageProps<"/runs">) {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Runs"
        description="Each run of an agent, newest first: its steps, the decisions made in it, and whether it is sealed in the evidence log."
      />
      <Suspense fallback={<Loading rows={8} />}>
        <List searchParams={searchParams} />
      </Suspense>
      <section className="pt-2">
        <SectionTitle>Text in traces</SectionTitle>
        <Suspense fallback={<Loading rows={1} />}>
          <Storing />
        </Suspense>
      </section>
    </div>
  );
}

// Whether the text of traces is kept, with the control to change it for an
// admin. The list above still shows when this cannot be read.
async function Storing() {
  const { role } = await requireSession();
  let settings: TraceSettings;
  try {
    settings = await api.traceSettings();
  } catch (err) {
    // A redirect to sign in must still go through.
    unstable_rethrow(err);
    return (
      <p className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">
        This setting could not be loaded just now. Reload the page to try again.
      </p>
    );
  }
  return <TraceSettingsControl settings={settings} canChange={can(role, "admin")} />;
}

async function List({ searchParams }: { searchParams: PageProps<"/runs">["searchParams"] }) {
  const params = await searchParams;
  const before = typeof params.before === "string" ? params.before : undefined;
  const agent = typeof params.agent === "string" && params.agent ? params.agent : undefined;
  const rows = await api.runs({ limit: PAGE_SIZE, before, agent });
  const last = rows.at(-1);

  const href = (next: { agent?: string; before?: string }) => {
    const query = new URLSearchParams();
    if (next.agent) query.set("agent", next.agent);
    if (next.before) query.set("before", next.before);
    const qs = query.toString();
    return qs ? `/runs?${qs}` : "/runs";
  };

  return (
    <div className="space-y-4">
      {agent && (
        <p className="text-sm text-muted-foreground">
          Runs of <span className="text-foreground">{agent}</span> only.{" "}
          <Link href="/runs" className="underline-offset-4 hover:text-foreground hover:underline">
            Show all agents
          </Link>
        </p>
      )}
      {rows.length === 0 ? (
        <Empty>
          {before
            ? "No older runs."
            : agent
              ? "No runs for this agent yet."
              : "No runs yet. A run appears here when an agent wraps its work in the SDK's run()."}
        </Empty>
      ) : (
        <RunsTable rows={rows} agentHref={(key) => href({ agent: key })} />
      )}
      <div className="flex justify-between text-sm">
        {before ? (
          <Link href={href({ agent })} className="text-muted-foreground hover:text-foreground">
            ← Newest
          </Link>
        ) : (
          <span />
        )}
        {rows.length === PAGE_SIZE && last && (
          <Link
            href={href({ agent, before: last.startedAt })}
            className="text-muted-foreground hover:text-foreground"
          >
            Older →
          </Link>
        )}
      </div>
    </div>
  );
}

function RunsTable({ rows, agentHref }: { rows: RunRow[]; agentHref: (key: string) => string }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Started</TableHead>
            <TableHead>Agent</TableHead>
            <TableHead>Name</TableHead>
            <TableHead className="text-right">Duration</TableHead>
            <TableHead className="text-right">Steps</TableHead>
            <TableHead>Decisions</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Sealed</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="tabular text-xs whitespace-nowrap">
                <Link
                  href={`/runs/${r.id}`}
                  className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                >
                  {dateTime(r.startedAt)}
                </Link>
              </TableCell>
              <TableCell className="text-sm">
                <Link
                  href={agentHref(r.agent)}
                  className="hover:underline hover:underline-offset-4"
                >
                  {r.agent}
                </Link>
              </TableCell>
              <TableCell className="text-sm">
                <Link
                  href={`/runs/${r.id}`}
                  className="block max-w-64 truncate underline-offset-4 hover:underline"
                >
                  {r.name ?? <span className="text-muted-foreground">Unnamed run</span>}
                </Link>
              </TableCell>
              <TableCell className="tabular text-right text-xs whitespace-nowrap">
                {r.endedAt ? (
                  duration(new Date(r.endedAt).getTime() - new Date(r.startedAt).getTime())
                ) : (
                  <span className="text-muted-foreground">still open</span>
                )}
              </TableCell>
              <TableCell className="tabular text-right font-mono text-xs">{r.steps}</TableCell>
              <TableCell>
                <OutcomeCountsText counts={r.decisions} />
              </TableCell>
              <TableCell>
                <RunStatusBadge status={r.status} />
              </TableCell>
              <TableCell>
                {r.closedEventSeq !== null ? (
                  <StatusText tone={r.purgedAt ? "quiet" : "normal"}>
                    Entry {r.closedEventSeq}
                    {r.purgedAt && ", steps deleted"}
                  </StatusText>
                ) : r.purgedAt ? (
                  <StatusText tone="quiet">Steps deleted</StatusText>
                ) : (
                  <StatusText tone="quiet">Not yet</StatusText>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
