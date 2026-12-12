"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions";
import { saveScores } from "@/app/actions/agents";
import { Button } from "@/components/ui/button";

// Saves every agent's score now, with its inputs, so it can be shown later
// exactly as it was.
export function SaveScores({ windowDays }: { windowDays: number }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(saveScores, {});
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="windowDays" value={windowDays} />
      <Button type="submit" variant="outline" disabled={pending}>
        {pending ? "Saving" : "Save scores now"}
      </Button>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </form>
  );
}
