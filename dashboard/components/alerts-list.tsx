import Link from "next/link";
import { ResolveAlert } from "@/components/alert-resolve";
import { Empty } from "@/components/page-header";
import { dateTime } from "@/lib/format";
import type { Alert, AlertKind } from "@/lib/types";

export const ALERT_LABELS: Record<AlertKind, string> = {
  blocked_repeatedly: "Blocked repeatedly",
  secret_found: "Secret in an action",
  injection_found: "Injected wording",
  unusual_action: "Unusual action",
  risk_score_high: "High risk score",
  kill_switch_on: "Kill switch on",
  evidence_check_failed: "Evidence check failed",
  run_limit_reached: "Run reached its budget",
  tool_changed: "Tool changed after approval",
};

// `canResolve` is false for a viewer, who sees alerts without the button.
export function AlertsList({
  open,
  openCount,
  resolved,
  canResolve,
}: {
  open: Alert[];
  openCount: number;
  resolved: Alert[];
  canResolve: boolean;
}) {
  return (
    <div className="space-y-8">
      <section className="space-y-3" data-testid="alerts-open">
        <h2 className="text-lg">
          Open <span className="tabular text-muted-foreground">{openCount}</span>
        </h2>
        {open.length === 0 ? (
          <Empty>Nothing needs a look.</Empty>
        ) : (
          <ul className="space-y-3">
            {open.map((a) => (
              <Row key={a.id} alert={a} canResolve={canResolve} />
            ))}
          </ul>
        )}
        {open.length > 0 && !canResolve && (
          <p className="text-xs text-muted-foreground">
            Resolving an alert needs the approver role.
          </p>
        )}
      </section>

      {resolved.length > 0 && (
        <section className="space-y-3" data-testid="alerts-resolved">
          <h2 className="text-lg text-muted-foreground">Resolved lately</h2>
          <ul className="space-y-3">
            {resolved.map((a) => (
              <Row key={a.id} alert={a} canResolve={false} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Row({ alert: a, canResolve }: { alert: Alert; canResolve: boolean }) {
  const isOpen = a.status === "open";
  return (
    <li
      data-testid={`alert-${a.kind}`}
      className={"rounded-xl border border-border bg-card p-5 " + (isOpen ? "" : "opacity-70")}
    >
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <p className="text-sm font-medium">{ALERT_LABELS[a.kind] ?? a.kind}</p>
            {a.agent && <p className="font-mono text-[13px] text-muted-foreground">{a.agent}</p>}
          </div>
          <p className="mt-2 text-sm">{a.summary}</p>
          <p className="mt-3 text-xs text-muted-foreground">
            <span className="tabular">First seen {dateTime(a.firstSeenAt)}</span>
            {a.occurrences > 1 && (
              <>
                <span className="mx-1.5 text-border">•</span>
                <span className="tabular">
                  seen {a.occurrences} times, last {dateTime(a.lastSeenAt)}
                </span>
              </>
            )}
            {a.decisionId && (
              <>
                <span className="mx-1.5 text-border">•</span>
                <Link href="/decisions" className="underline underline-offset-4">
                  Decisions
                </Link>
              </>
            )}
            {!isOpen && a.resolvedAt && (
              <>
                <span className="mx-1.5 text-border">•</span>
                <span>
                  resolved by {a.resolvedBy ?? "someone"} {dateTime(a.resolvedAt)}
                </span>
              </>
            )}
          </p>
        </div>
        {isOpen && canResolve && <ResolveAlert id={a.id} />}
      </div>
    </li>
  );
}
