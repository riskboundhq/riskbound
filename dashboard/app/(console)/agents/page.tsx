import type { Metadata } from "next";
import { Suspense } from "react";
import { AgentActions } from "@/components/agent-actions";
import { StatusBadge } from "@/components/badges";
import { Empty, Loading, PageHeader } from "@/components/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api } from "@/lib/api";
import { money } from "@/lib/format";

export const metadata: Metadata = { title: "Agents" };

export default function AgentsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Agents"
        description="Every registered agent and its limits. Pause one to stop it for now; kill it to stop it for good."
      />
      <Suspense fallback={<Loading />}>
        <List />
      </Suspense>
    </div>
  );
}

async function List() {
  const agents = await api.agents();
  if (agents.length === 0) return <Empty>No agents registered yet.</Empty>;
  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Agent</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Daily cap</TableHead>
            <TableHead className="text-right">Per minute</TableHead>
            <TableHead className="text-right">Controls</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {agents.map((a) => (
            <TableRow key={a.id}>
              <TableCell>
                <div className="font-mono text-sm">{a.key}</div>
                <div className="text-xs text-muted-foreground">{a.name}</div>
              </TableCell>
              <TableCell>
                <StatusBadge status={a.status} />
              </TableCell>
              <TableCell className="text-right font-mono text-xs">
                {a.dailySpendCapMinor === null ? "no cap" : money(a.dailySpendCapMinor, "USD")}
              </TableCell>
              <TableCell className="text-right font-mono text-xs">
                {a.ratePerMinute ?? "no limit"}
              </TableCell>
              <TableCell>
                <AgentActions agent={a} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
