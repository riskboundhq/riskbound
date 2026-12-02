import { OutcomeBadge, StatusBadge } from "@/components/badges";
import { Empty } from "@/components/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { dateTime, describeParams, money } from "@/lib/format";
import type { DecisionRow } from "@/lib/types";

export function DecisionsTable({ rows }: { rows: DecisionRow[] }) {
  if (rows.length === 0) return <Empty>No decisions yet.</Empty>;
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>When</TableHead>
            <TableHead>Agent</TableHead>
            <TableHead>Action</TableHead>
            <TableHead className="text-right">Amount</TableHead>
            <TableHead>Outcome</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Why</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((d) => (
            <TableRow key={d.id}>
              <TableCell className="font-mono text-xs whitespace-nowrap text-muted-foreground">
                {dateTime(d.createdAt)}
              </TableCell>
              <TableCell className="font-mono text-xs">{d.agent}</TableCell>
              <TableCell>
                <div className="font-mono text-xs">{d.tool}</div>
                <div className="max-w-64 truncate text-xs text-muted-foreground">
                  {describeParams(d.params)}
                </div>
              </TableCell>
              <TableCell className="text-right font-mono text-xs whitespace-nowrap">
                {money(d.amountMinor, d.currency)}
              </TableCell>
              <TableCell>
                <OutcomeBadge outcome={d.outcome} />
              </TableCell>
              <TableCell>
                <StatusBadge status={d.status} />
              </TableCell>
              <TableCell className="font-mono text-xs text-muted-foreground">
                {d.reasons.join(", ")}
                {d.policyVersion !== null && (
                  <span className="ml-1 opacity-60">v{d.policyVersion}</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
