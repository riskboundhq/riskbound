"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions";
import { activatePolicy } from "@/app/actions/policies";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";

export function MakeLive({
  version,
  liveVersion,
}: {
  version: number;
  liveVersion: number | null;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(activatePolicy, {});

  return (
    <div className="flex flex-col items-start gap-2">
      <ConfirmDialog
        trigger={<Button>Make v{version} live</Button>}
        title={`Make version ${version} live?`}
        description={
          <>
            Every new decision will use this version from now on
            {liveVersion ? `, and version ${liveVersion} stops applying` : ""}. This is recorded
            with your name.
          </>
        }
        confirm="Make live"
        action={action}
        pending={pending}
      >
        <input type="hidden" name="version" value={version} />
      </ConfirmDialog>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </div>
  );
}
