"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions";
import { stopRun } from "@/app/actions/runs";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { dateTime, money } from "@/lib/format";
import type { RunControl } from "@/lib/types";

const of = (limit: number | null, text: (n: number) => string) =>
  limit === null ? "" : ` of ${text(limit)}`;

// What a run has used against its budget, and the button that stops it.
export function RunControlPanel({ control, canStop }: { control: RunControl; canStop: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(stopRun, {});
  const { stopped, agents } = control;
  return (
    <div
      className="space-y-4 rounded-xl border border-border bg-card p-5"
      data-testid="run-control"
    >
      {stopped ? (
        <p role="status" data-testid="run-stopped" className="text-sm">
          <span className="text-[#ef8597]">Stopped</span> by {stopped.by} on {dateTime(stopped.at)}
          {stopped.reason ? `: ${stopped.reason}.` : "."} Every later action that names this run is
          blocked. The agent&apos;s other runs go on.
        </p>
      ) : (
        <div className="flex flex-wrap items-start justify-between gap-4">
          <p className="max-w-2xl text-sm text-muted-foreground">
            Counted from the actions Riskbound checked in this run. Steps the agent reported are not
            counted.
          </p>
          {canStop && (
            <ConfirmDialog
              trigger={
                <Button size="sm" variant="outline" className="text-[#ef8597] hover:text-[#ef8597]">
                  Stop run
                </Button>
              }
              title="Stop this run?"
              description="Every later action that names this run will be blocked. The agent's other runs go on. A stopped run cannot be started again; the agent has to begin a new one."
              confirm="Stop run"
              destructive
              action={action}
              pending={pending}
            >
              <input type="hidden" name="id" value={control.runId} />
              <label className="grid gap-1.5 text-xs text-muted-foreground">
                Reason (optional)
                <Input name="reason" maxLength={500} autoComplete="off" />
              </label>
            </ConfirmDialog>
          )}
        </div>
      )}
      {agents.length > 0 && (
        <dl className="grid gap-4 text-sm sm:grid-cols-3">
          {agents.map((a) => (
            <div key={a.agent} className="contents">
              <div>
                <dt className="text-xs text-muted-foreground">
                  Actions{agents.length > 1 ? ` (${a.agent})` : ""}
                </dt>
                <dd className="mt-1 font-mono">
                  {a.actions}
                  {of(a.budget.maxActions, String)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Spend</dt>
                <dd className="mt-1 font-mono">
                  {money(a.spentMinor, "USD")}
                  {of(a.budget.maxSpendMinor, (n) => money(n, "USD"))}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Time limit</dt>
                <dd className="mt-1 font-mono">
                  {a.budget.maxMinutes === null ? "none" : `${a.budget.maxMinutes} min`}
                </dd>
              </div>
            </div>
          ))}
        </dl>
      )}
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </div>
  );
}
