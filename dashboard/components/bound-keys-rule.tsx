"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions";
import { setBoundKeysOnly } from "@/app/actions/keys";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import type { BindingRule } from "@/lib/types";

// Whether the organisation only accepts agent keys bound to an agent. A key
// bound to nothing may name any agent, so with the rule off the name of the
// agent in the record is what the caller said, not what its key proved.
export function BoundKeysRule({ rule }: { rule: BindingRule }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(setBoundKeysOnly, {});
  const n = rule.unboundKeys;
  const keys = `${n} agent key${n === 1 ? " is" : "s are"}`;
  return (
    <div className="space-y-4 rounded-xl border border-border bg-card p-5" data-testid="bound-rule">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl space-y-2">
          <p className="text-sm">
            {rule.boundOnly
              ? "Only agent keys bound to an agent are accepted."
              : "Agent keys that are bound to no agent are accepted."}
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            A bound key works for its own agent and no other, so the agent named in a decision is
            the one its key proves. A key bound to no agent may name any agent.{" "}
            {rule.boundOnly
              ? n > 0
                ? `${keys} bound to no agent and refused. Make a new key for each agent, then revoke the old one.`
                : "Every live agent key is bound."
              : n > 0
                ? `${keys} bound to no agent today.`
                : "Every live agent key is bound, so turning this on stops nothing."}
          </p>
        </div>
        {rule.boundOnly ? (
          <form action={action}>
            <input type="hidden" name="on" value="false" />
            <Button type="submit" size="sm" variant="outline" disabled={pending}>
              Accept unbound keys again
            </Button>
          </form>
        ) : (
          <ConfirmDialog
            trigger={
              <Button size="sm" variant="outline">
                Accept bound keys only
              </Button>
            }
            title="Accept bound keys only?"
            description={
              n > 0
                ? `${keys} bound to no agent. They stop working the moment this is on, and the agents using them are refused. Make a bound key for each of those agents first.`
                : "Every live agent key is bound, so nothing stops working. From now on a key cannot be made without its agent."
            }
            confirm="Accept bound keys only"
            destructive={n > 0}
            action={action}
            pending={pending}
          >
            <input type="hidden" name="on" value="true" />
          </ConfirmDialog>
        )}
      </div>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </div>
  );
}
