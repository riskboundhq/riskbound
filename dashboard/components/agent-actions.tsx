"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions";
import { setAgentStatus } from "@/app/actions/agents";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import type { Agent } from "@/lib/types";

export function AgentActions({ agent }: { agent: Agent }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(setAgentStatus, {});

  if (agent.status === "killed") {
    return <span className="text-xs text-muted-foreground">Killed agents stay stopped</span>;
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex justify-end gap-2">
        <form action={action}>
          <input type="hidden" name="key" value={agent.key} />
          <input
            type="hidden"
            name="status"
            value={agent.status === "active" ? "paused" : "active"}
          />
          <Button type="submit" size="sm" variant="outline" disabled={pending}>
            {agent.status === "active" ? "Pause" : "Resume"}
          </Button>
        </form>
        <ConfirmDialog
          trigger={
            <Button size="sm" variant="outline" className="text-[#ef8597] hover:text-[#ef8597]">
              Kill
            </Button>
          }
          title={`Kill ${agent.key}?`}
          description="Every action from this agent will be blocked for good. A killed agent cannot be resumed; it has to be registered again. Use Pause to stop it for now."
          confirm="Kill agent"
          destructive
          action={action}
          pending={pending}
        >
          <input type="hidden" name="key" value={agent.key} />
          <input type="hidden" name="status" value="killed" />
        </ConfirmDialog>
      </div>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </div>
  );
}
