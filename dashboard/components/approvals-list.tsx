import { ApprovalActions } from "@/components/approval-actions";
import { Empty } from "@/components/page-header";
import { describeParams, money, timeLeft } from "@/lib/format";
import type { PendingApproval } from "@/lib/types";

export function ApprovalsList({ items, now }: { items: PendingApproval[]; now: number }) {
  if (items.length === 0) return <Empty>Nothing is waiting for a decision.</Empty>;
  return (
    <ul className="divide-y divide-border rounded-md border border-border">
      {items.map((a) => {
        const amount =
          typeof a.params.amount_minor === "number"
            ? money(a.params.amount_minor, (a.params.currency as string) ?? null)
            : null;
        return (
          <li
            key={a.id}
            className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0">
              <p className="text-sm">
                <span className="font-mono">{a.agent}</span> wants to run{" "}
                <span className="font-mono">{a.tool}</span>
                {amount && (
                  <>
                    {" "}
                    for <span className="font-medium">{amount}</span>
                  </>
                )}
              </p>
              <p className="mt-1 truncate text-xs text-muted-foreground">
                {describeParams(a.params)}
              </p>
              <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                rule {a.reasons.join(", ")} · {timeLeft(a.expiresAt, now)}
              </p>
            </div>
            <ApprovalActions id={a.id} />
          </li>
        );
      })}
    </ul>
  );
}
