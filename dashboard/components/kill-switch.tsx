"use client";

import { useActionState } from "react";
import { setKillSwitch, type ActionState } from "@/app/actions";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

// Turning the switch on stops every agent at once, so it asks first.
// Releasing it does not need a confirmation.
export function KillSwitchControl({ on }: { on: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(setKillSwitch, {});

  if (on) {
    return (
      <form action={action} className="flex flex-col items-start gap-2">
        <input type="hidden" name="on" value="false" />
        <Button type="submit" variant="outline" disabled={pending}>
          Release kill switch
        </Button>
        {state.error && (
          <p role="alert" className="text-xs text-destructive">
            {state.error}
          </p>
        )}
      </form>
    );
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <ConfirmDialog
        trigger={
          <Button variant="outline" className="text-[#ef8597] hover:text-[#ef8597]">
            Stop all agents
          </Button>
        }
        title="Stop every agent?"
        description="Every action from every agent will be blocked until someone releases the switch. This is recorded with your name."
        confirm="Stop all agents"
        destructive
        action={action}
        pending={pending}
      >
        <input type="hidden" name="on" value="true" />
        <Textarea
          name="reason"
          aria-label="Reason"
          placeholder="Reason (recorded)"
          maxLength={500}
          required
        />
      </ConfirmDialog>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </div>
  );
}
