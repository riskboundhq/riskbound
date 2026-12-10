import type { Metadata } from "next";
import { Suspense } from "react";
import { AddAgent } from "@/components/add-agent";
import { AgentActions } from "@/components/agent-actions";
import { ToolsRuleBox, ToolsTable } from "@/components/agent-tools";
import { StatusBadge } from "@/components/badges";
import { RunBudget } from "@/components/run-budget";
import { Empty, Loading, PageHeader } from "@/components/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api, requireSession } from "@/lib/api";
import { can } from "@/lib/roles";
import { money } from "@/lib/format";

export const metadata: Metadata = { title: "Agents" };

export default function AgentsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Agents"
        description="Every registered agent and its limits, for a day, a minute and one run. Pause one to stop it for now; kill it to stop it for good."
      >
        <Suspense fallback={null}>
          <AddButton />
        </Suspense>
      </PageHeader>
      <Suspense fallback={<Loading />}>
        <List />
      </Suspense>
      <Suspense fallback={null}>
        <Tools />
      </Suspense>
    </div>
  );
}

// The tools agents are offered through the gateway, and which are approved.
// Nothing is shown on a backend from before approved tools, or before a
// gateway has reported any.
async function Tools() {
  const [{ role }, tools, rule] = await Promise.all([
    requireSession(),
    api.tools(),
    api.toolsRule(),
  ]);
  if (!tools || !rule) return null;
  const admin = can(role, "admin");
  return (
    <section className="space-y-4 pt-6">
      <div>
        <h2 className="text-lg font-medium">Tools</h2>
        <p className="max-w-2xl text-sm text-muted-foreground">
          What each agent is offered through the gateway. Approving a tool approves its name,
          description and inputs as they are now. If any of them changes, you are told and the tool
          waits to be approved again.
        </p>
      </div>
      {admin && <ToolsRuleBox rule={rule} />}
      {tools.length === 0 ? (
        <Empty>
          No tools on record yet. The gateway reports an agent&apos;s tools the first time the agent
          lists or calls them.
        </Empty>
      ) : (
        <ToolsTable tools={tools} canApprove={admin} />
      )}
    </section>
  );
}

// Adding an agent is for admins.
async function AddButton() {
  const { role } = await requireSession();
  return can(role, "admin") ? <AddAgent /> : null;
}

async function List() {
  const [{ role }, agents] = await Promise.all([requireSession(), api.agents()]);
  // Pausing, resuming and killing are for admins. Others see the list.
  const admin = can(role, "admin");
  if (agents.length === 0) {
    return (
      <Empty>
        No agents registered yet. An agent has to be registered before Riskbound will check its
        actions{admin ? ": use Add agent, above." : "."}
      </Empty>
    );
  }
  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Agent</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Daily cap</TableHead>
            <TableHead className="text-right">Per minute</TableHead>
            <TableHead className="text-right">Per run</TableHead>
            {admin && <TableHead className="text-right">Controls</TableHead>}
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
                <RunBudget agent={a} canChange={admin} />
              </TableCell>
              {admin && (
                <TableCell>
                  <AgentActions agent={a} />
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
