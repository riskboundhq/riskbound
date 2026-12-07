import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { StatusBadge } from "@/components/badges";
import { Empty, Loading, PageHeader } from "@/components/page-header";
import { SaveScores } from "@/components/save-scores";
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

export const metadata: Metadata = { title: "Risk" };

export default function WatchPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Risk"
        description="Every agent seen, the tools it used and how its requests ended. Open an agent for its risk score and what its behaviour model has learned."
      >
        <Suspense fallback={null}>
          <SaveControl />
        </Suspense>
      </PageHeader>
      <Suspense fallback={<Loading rows={5} />}>
        <Inventory />
      </Suspense>
    </div>
  );
}

// Saving scores writes to the record, so it is for admins.
async function SaveControl() {
  const { role } = await requireSession();
  return can(role, "admin") ? <SaveScores windowDays={30} /> : null;
}

async function Inventory() {
  const agents = await api.inventory();
  if (agents.length === 0) return <Empty>No agents yet. Register one or send a decision.</Empty>;
  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Agent</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Tools</TableHead>
            <TableHead className="text-right">Requests</TableHead>
            <TableHead>Outcomes</TableHead>
            <TableHead>Results</TableHead>
            <TableHead className="text-right">Via gateway</TableHead>
            <TableHead>Last seen</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {agents.map((a) => (
            <TableRow key={a.key}>
              <TableCell>
                <Link
                  href={`/watch/${encodeURIComponent(a.key)}`}
                  className="font-mono text-sm underline-offset-4 hover:underline"
                >
                  {a.key}
                </Link>
                <div className="text-xs text-muted-foreground">{a.name ?? "Not registered"}</div>
              </TableCell>
              <TableCell>
                <StatusBadge status={a.status} />
              </TableCell>
              <TableCell className="max-w-56 font-mono text-xs whitespace-normal break-words">
                {a.tools.length === 0 ? "none yet" : a.tools.map((t) => t.tool).join(", ")}
              </TableCell>
              <TableCell className="text-right font-mono text-xs">{a.requests}</TableCell>
              <TableCell className="font-mono text-xs whitespace-nowrap">
                {a.outcomes.allow} allow · {a.outcomes.ask_human} ask · {a.outcomes.dry_run} dry ·{" "}
                {a.outcomes.block} block
              </TableCell>
              <TableCell className="font-mono text-xs whitespace-nowrap">
                {a.results.executed} ran · {a.results.failed} failed
              </TableCell>
              <TableCell className="text-right font-mono text-xs">
                {a.requests === 0 ? "—" : `${Math.round((100 * a.via.gateway) / a.requests)}%`}
              </TableCell>
              <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                {a.lastSeenAt ? dateTime(a.lastSeenAt) : "never"}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
