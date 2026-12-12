"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions";
import { revokeKey } from "@/app/actions/keys";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import type { KeyView } from "@/lib/types";

// Revoking stops whatever uses the key, so it confirms first.
export function RevokeKey({ keyView }: { keyView: KeyView }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(revokeKey, {});
  return (
    <div className="flex flex-col items-end gap-1">
      <ConfirmDialog
        trigger={
          <Button size="sm" variant="outline" className="text-[#ef8597] hover:text-[#ef8597]">
            Revoke
          </Button>
        }
        title={`Revoke ${keyView.name}?`}
        description="Every request with this key will be refused from now on. Code that uses it stops working until it gets a new key. A revoked key cannot be brought back."
        confirm="Revoke key"
        destructive
        action={action}
        pending={pending}
      >
        <input type="hidden" name="id" value={keyView.id} />
      </ConfirmDialog>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </div>
  );
}
