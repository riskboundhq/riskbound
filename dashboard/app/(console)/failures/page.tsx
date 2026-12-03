import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { StatusBadge } from "@/components/badges";
import { Empty, FilterLink, Loading, PageHeader } from "@/components/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api } from "@/lib/api";
import { dateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Failures" };

const WINDOWS = [7, 30, 90];

export default function FailuresPage({ searchParams }: PageProps<"/failures">) {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Failures"
        description="Actions that were blocked, failed, refused by a person or left unanswered, grouped by cause."
      />
      <Suspense fallback={<Loading rows={6} />}>
        <Groups searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Groups({ searchParams }: { searchParams: PageProps<"/failures">["searchParams"] }) {
  const query = await searchParams;
  const days = WINDOWS.find((d) => String(d) === query.window) ?? 30;
  const agent = typeof query.agent === "string" && query.agent ? query.agent : undefined;
  const report = await api.failures({ windowDays: days, agent });

  const href = (d: number) => {
    const q = new URLSearchParams({ window: String(d) });
    if (agent) q.set("agent", agent);
    return `/failures?${q}`;
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {WINDOWS.map((d) => (
          <FilterLink key={d} href={href(d)} current={d === days}>
            {d} days
          </FilterLink>
        ))}
        {agent && (
          <Link
            href={`/failures?window=${days}`}
            className="rounded-full border border-border px-3 py-1 font-mono text-xs text-muted-foreground hover:text-foreground"
          >
            agent: {agent} ✕
          </Link>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {report.failures} failure{report.failures === 1 ? "" : "s"} in {report.groups.length} group
        {report.groups.length === 1 ? "" : "s"}. Grouped by {report.grouper} rules: policy rule,
        error type and tool.
        {report.truncated && " Only the newest 5,000 failures were read."}
      </p>
      {report.groups.length === 0 ? (
        <Empty>No failures in this window.</Empty>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Cause</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Tool</TableHead>
                <TableHead className="text-right">Count</TableHead>
                <TableHead>Agents</TableHead>
                <TableHead>Last seen</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.groups.map((g) => (
                <TableRow key={g.id}>
                  <TableCell className="max-w-96">
                    <div className="text-sm">{g.label}</div>
                    <div className="font-mono text-[11px] text-muted-foreground">{g.cause}</div>
                    {g.sampleDetail && (
                      <div
                        className="mt-1 truncate text-xs text-muted-foreground"
                        title={g.sampleDetail}
                      >
                        e.g. {g.sampleDetail}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={g.kind} />
                  </TableCell>
                  <TableCell className="font-mono text-xs">{g.tool}</TableCell>
                  <TableCell className="text-right font-mono text-sm">{g.count}</TableCell>
                  <TableCell className="font-mono text-xs">{g.agents.join(", ")}</TableCell>
                  <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                    {dateTime(g.lastAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
