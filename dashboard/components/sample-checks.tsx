"use client";

import { useActionState } from "react";
import { trySamples, type SampleState } from "@/app/actions/policies";
import { OutcomeBadge } from "@/components/badges";
import { Button } from "@/components/ui/button";
import { money } from "@/lib/format";
import type { Outcome } from "@/lib/types";

// What the live policy answers for three sample refunds, for someone with
// no agent code yet. It asks the simulator: nothing is recorded.
export function SampleChecks({ agent }: { agent: string }) {
  const [state, action, pending] = useActionState<SampleState, FormData>(trySamples, {});
  return (
    <form action={action} className="grid gap-3" data-testid="sample-checks">
      <input type="hidden" name="agent" value={agent} />
      <p className="text-sm text-muted-foreground">
        No code yet? See what the live policy answers for three sample refunds. This asks the
        simulator, so nothing is recorded and no limit is used.
      </p>
      {state.results && (
        <ul className="grid gap-2 rounded-xl border border-border p-3 text-sm">
          {state.results.map((r) => (
            <li key={r.amountMinor} className="flex flex-wrap items-center gap-3">
              <span className="w-20 font-mono text-xs">{money(r.amountMinor, "USD")}</span>
              <OutcomeBadge outcome={r.outcome as Outcome} />
              <span className="font-mono text-xs text-muted-foreground">
                {r.reasons.join(", ")}
              </span>
            </li>
          ))}
        </ul>
      )}
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      <Button type="submit" variant="outline" disabled={pending} className="justify-self-start">
        {pending ? "Checking…" : "Try three sample refunds"}
      </Button>
    </form>
  );
}
