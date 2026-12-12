"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions";
import { openBilling } from "@/app/actions/billing";
import { Button } from "@/components/ui/button";

// Opens Stripe's own page: to add a way to pay, or to manage it (ADR 0051).
export function BillingLink({ kind, children }: { kind: "checkout" | "portal"; children: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(openBilling, {});
  return (
    <form action={action} className="grid gap-2">
      <input type="hidden" name="kind" value={kind} />
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      <div>
        <Button
          type="submit"
          variant={kind === "checkout" ? "default" : "outline"}
          disabled={pending}
        >
          {pending ? "Opening Stripe…" : children}
        </Button>
      </div>
    </form>
  );
}
