"use client";

import Link from "next/link";
import { useActionState } from "react";
import { addAgent, type AddAgentState } from "@/app/actions/agents";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

// Registers an agent. An agent that is not registered is blocked on its
// first action, so this is where a new one starts.
export function AddAgent() {
  const [state, action, pending] = useActionState<AddAgentState, FormData>(addAgent, {});
  return (
    <div className="flex flex-col items-end gap-1" data-testid="add-agent">
      <ConfirmDialog
        trigger={<Button size="sm">Add agent</Button>}
        title="Add an agent"
        description="An agent has to be registered before Riskbound will check its actions. The name is the one its code sends with every action. Leave a limit empty for none; a budget for one run is set afterwards, in the list."
        confirm="Add agent"
        action={action}
        pending={pending}
      >
        <div className="grid gap-3">
          <label className="grid gap-1.5 text-xs text-muted-foreground">
            Name in code
            <Input
              name="key"
              required
              maxLength={120}
              spellCheck={false}
              autoComplete="off"
              placeholder="support-bot"
            />
          </label>
          <label className="grid gap-1.5 text-xs text-muted-foreground">
            What it does (optional)
            <Input
              name="name"
              maxLength={200}
              autoComplete="off"
              placeholder="Answers support tickets"
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-xs text-muted-foreground">
              Daily spending cap (USD)
              <Input
                name="daily_cap"
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                placeholder="no cap"
              />
            </label>
            <label className="grid gap-1.5 text-xs text-muted-foreground">
              Actions a minute
              <Input
                name="rate"
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                placeholder="no limit"
              />
            </label>
          </div>
        </div>
      </ConfirmDialog>
      {state.error && (
        <p role="alert" className="max-w-xs text-right text-xs text-destructive">
          {state.error}
        </p>
      )}
      {!state.error && state.added && (
        <p
          role="status"
          data-testid="agent-added"
          className="max-w-xs text-right text-xs text-muted-foreground"
        >
          Added {state.added}. Its code needs a key: make one on the{" "}
          <Link href="/keys" className="underline underline-offset-4">
            Keys
          </Link>{" "}
          page.
        </p>
      )}
    </div>
  );
}
