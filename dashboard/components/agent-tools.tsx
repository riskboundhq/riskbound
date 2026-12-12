"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions";
import { approveTools, setApprovedToolsOnly } from "@/app/actions/tools";
import { StatusText, type Tone } from "@/components/badges";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { dateTime } from "@/lib/format";
import type { AgentTool, ToolsRule } from "@/lib/types";

// The tools each agent is offered through the gateway, and which of them a
// person has approved (ADR 0038). A tool's definition is what the model
// reads to decide when to call it, and a tool server can change it later.

const STATUS: Record<AgentTool["status"], { label: string; tone: Tone }> = {
  approved: { label: "Approved", tone: "normal" },
  new: { label: "Not approved", tone: "caution" },
  changed: { label: "Changed since approval", tone: "stop" },
};

function Approve({
  agent,
  server,
  tool,
  label,
}: {
  agent: string;
  server: string;
  tool?: string;
  label: string;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(approveTools, {});
  return (
    <form action={action} className="inline-flex items-center gap-2">
      <input type="hidden" name="agent" value={agent} />
      <input type="hidden" name="server" value={server} />
      {tool && <input type="hidden" name="tool" value={tool} />}
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        {pending ? "Approving" : label}
      </Button>
      {state.error && (
        <span role="alert" className="text-xs text-destructive">
          {state.error}
        </span>
      )}
    </form>
  );
}

export function ToolsRuleBox({ rule }: { rule: ToolsRule }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(setApprovedToolsOnly, {});
  const n = rule.unapproved;
  const tools = `${n} tool${n === 1 ? " is" : "s are"}`;
  return (
    <div className="space-y-4 rounded-xl border border-border bg-card p-5" data-testid="tools-rule">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl space-y-2">
          <p className="text-sm">
            {rule.approvedOnly
              ? "Agents are offered approved tools only."
              : "Agents are offered every tool their tool server has."}
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            A tool&apos;s name, description and inputs are what the model reads to decide when to
            call it. A tool server can change them after you looked. With this on, the gateway hides
            and refuses any tool that is not approved, or that changed since.{" "}
            {n > 0
              ? rule.approvedOnly
                ? `${tools} not approved and cannot be used.`
                : `${tools} not approved today.`
              : "Every tool on record is approved."}
          </p>
        </div>
        {rule.approvedOnly ? (
          <form action={action}>
            <input type="hidden" name="on" value="false" />
            <Button type="submit" size="sm" variant="outline" disabled={pending}>
              Offer every tool again
            </Button>
          </form>
        ) : (
          <ConfirmDialog
            trigger={
              <Button size="sm" variant="outline">
                Offer approved tools only
              </Button>
            }
            title="Offer approved tools only?"
            description={
              n > 0
                ? `${tools} not approved. Agents lose them within a minute of turning this on. Approve the tools your agents need first.`
                : "Every tool on record is approved, so nothing stops working. From now on a new or changed tool waits for a person."
            }
            confirm="Offer approved tools only"
            destructive={n > 0}
            action={action}
            pending={pending}
          >
            <input type="hidden" name="on" value="true" />
          </ConfirmDialog>
        )}
      </div>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </div>
  );
}

export function ToolsTable({ tools, canApprove }: { tools: AgentTool[]; canApprove: boolean }) {
  // One block for each agent and tool server.
  const groups = new Map<string, AgentTool[]>();
  for (const t of tools) {
    const key = `${t.agent}\u0000${t.server}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  return (
    <div className="space-y-6" data-testid="agent-tools">
      {[...groups.values()].map((group) => {
        const { agent, server } = group[0]!;
        const waiting = group.filter((t) => t.status !== "approved").length;
        return (
          <div key={`${agent}/${server}`} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm">
                <span className="font-mono">{agent}</span>
                <span className="text-muted-foreground"> on tool server </span>
                <span className="font-mono">{server}</span>
              </p>
              {canApprove && waiting > 1 && (
                <Approve agent={agent} server={server} label={`Approve all ${waiting}`} />
              )}
            </div>
            <div className="overflow-x-auto rounded-xl border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Tool</TableHead>
                    <TableHead>Standing</TableHead>
                    <TableHead>Last seen</TableHead>
                    <TableHead>Approved by</TableHead>
                    {canApprove && <TableHead className="text-right">Approve</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {group.map((t) => (
                    <TableRow key={t.tool}>
                      <TableCell>
                        <div className="font-mono text-sm">{t.tool}</div>
                        {t.findings.length > 0 && (
                          <div className="text-xs text-amber-200">
                            Its description carries wording that tries to steer a model.
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <StatusText tone={STATUS[t.status].tone}>
                          {STATUS[t.status].label}
                        </StatusText>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {dateTime(t.lastSeenAt)}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {t.approvedBy ?? "nobody yet"}
                      </TableCell>
                      {canApprove && (
                        <TableCell className="text-right">
                          {t.status !== "approved" && (
                            <Approve
                              agent={agent}
                              server={server}
                              tool={t.tool}
                              label={t.status === "changed" ? "Approve the change" : "Approve"}
                            />
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        );
      })}
    </div>
  );
}
