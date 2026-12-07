import { ApprovalActions } from "@/components/approval-actions";
import { Findings } from "@/components/findings";
import { Empty } from "@/components/page-header";
import { money, timeLeft } from "@/lib/format";
import type { PendingApproval } from "@/lib/types";

// Params worth reading at a glance, as small chips. The amount is shown on
// its own, large; everything else stays in the decision's full record.
function details(params: Record<string, unknown>) {
  return Object.entries(params)
    .filter(([key]) => key !== "amount_minor" && key !== "currency")
    .map(([key, value]) => ({
      key,
      value: typeof value === "object" ? JSON.stringify(value) : String(value),
    }));
}

// `canAnswer` is false for a viewer, who sees the requests without the
// Approve and Reject controls.
export function ApprovalsList({
  items,
  now,
  canAnswer,
}: {
  items: PendingApproval[];
  now: number;
  canAnswer: boolean;
}) {
  if (items.length === 0) return <Empty>Nothing is waiting for a decision.</Empty>;
  if (!canAnswer) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          You can see requests. Answering them needs the approver role.
        </p>
        <Requests items={items} now={now} canAnswer={false} />
      </div>
    );
  }
  return <Requests items={items} now={now} canAnswer />;
}

function Requests({
  items,
  now,
  canAnswer,
}: {
  items: PendingApproval[];
  now: number;
  canAnswer: boolean;
}) {
  return (
    <ul className="space-y-3">
      {items.map((a) => {
        const amount =
          typeof a.params.amount_minor === "number"
            ? money(a.params.amount_minor, (a.params.currency as string) ?? null)
            : null;
        return (
          <li
            key={a.id}
            className="rounded-xl border border-border bg-card p-5 transition-colors hover:border-white/10"
          >
            <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <p className="text-sm">
                    <span className="font-medium">{a.agent}</span>
                    <span className="text-muted-foreground"> wants to </span>
                    <span className="font-mono text-[13px]">{a.tool}</span>
                  </p>
                  {amount && <p className="font-heading tabular text-2xl font-light">{amount}</p>}
                </div>
                <ul className="mt-3 flex flex-wrap gap-1.5">
                  {details(a.params).map((d) => (
                    <li
                      key={d.key}
                      className="max-w-72 truncate rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground"
                    >
                      <span className="text-muted-foreground/70">{d.key}</span> {d.value}
                    </li>
                  ))}
                </ul>
                <Findings items={a.findings} className="mt-2" />
                <p className="mt-3 text-xs text-muted-foreground">
                  Asked by rule <span className="font-mono">{a.reasons.join(", ")}</span>
                  <span className="mx-1.5 text-border">•</span>
                  <span className="tabular">{timeLeft(a.expiresAt, now)}</span>
                </p>
              </div>
              {canAnswer && <ApprovalActions id={a.id} />}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
