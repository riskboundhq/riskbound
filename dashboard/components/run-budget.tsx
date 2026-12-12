"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions";
import { saveRunBudget } from "@/app/actions/agents";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { money } from "@/lib/format";
import type { Agent } from "@/lib/types";

// The budget as one short line, such as "50 actions · $200.00 · 30 min".
export function runBudgetText(agent: Agent): string {
  const parts = [
    agent.runMaxActions != null && `${agent.runMaxActions} actions`,
    agent.runMaxSpendMinor != null && money(agent.runMaxSpendMinor, "USD"),
    agent.runMaxMinutes != null && `${agent.runMaxMinutes} min`,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "no budget";
}

// The budget for each run of one agent, with a form to change it. Without
// `canChange` (a person who is not an admin) only the budget is shown.
export function RunBudget({ agent, canChange }: { agent: Agent; canChange: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(saveRunBudget, {});
  return (
    <div className="flex flex-col items-end gap-1" data-testid={`run-budget-${agent.key}`}>
      <span className="font-mono text-xs">{runBudgetText(agent)}</span>
      {canChange && agent.status !== "killed" && (
        <ConfirmDialog
          trigger={
            <Button size="sm" variant="ghost" className="h-auto px-0 py-0 text-xs underline">
              Change
            </Button>
          }
          title={`Budget for one run of ${agent.key}`}
          description="When a run reaches a limit, its next action is blocked and an alert opens. The agent's other runs go on. Leave a field empty for no limit. A run is counted from the actions Riskbound checked in it, and only actions that name their run are counted."
          confirm="Save budget"
          action={action}
          pending={pending}
        >
          <input type="hidden" name="key" value={agent.key} />
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="grid gap-1.5 text-xs text-muted-foreground">
              Actions
              <Input
                name="max_actions"
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                placeholder="no limit"
                defaultValue={agent.runMaxActions ?? ""}
              />
            </label>
            <label className="grid gap-1.5 text-xs text-muted-foreground">
              Spend (USD)
              <Input
                name="max_spend"
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                placeholder="no limit"
                defaultValue={
                  agent.runMaxSpendMinor != null ? (agent.runMaxSpendMinor / 100).toFixed(2) : ""
                }
              />
            </label>
            <label className="grid gap-1.5 text-xs text-muted-foreground">
              Minutes
              <Input
                name="max_minutes"
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                placeholder="no limit"
                defaultValue={agent.runMaxMinutes ?? ""}
              />
            </label>
          </div>
        </ConfirmDialog>
      )}
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </div>
  );
}
