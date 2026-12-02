"use client";

import { useActionState, useState } from "react";
import { resolveApproval, type ActionState } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function ApprovalActions({ id }: { id: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(resolveApproval, {});
  const [note, setNote] = useState("");

  return (
    <form action={action} className="flex flex-col gap-2 sm:items-end">
      <input type="hidden" name="id" value={id} />
      <div className="flex w-full flex-wrap gap-2 sm:justify-end">
        <Input
          name="note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Note (optional)"
          aria-label="Note"
          className="h-8 w-full sm:w-48"
          maxLength={500}
        />
        <Button type="submit" name="decision" value="reject" variant="outline" disabled={pending}>
          Reject
        </Button>
        <Button type="submit" name="decision" value="approve" disabled={pending}>
          Approve
        </Button>
      </div>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </form>
  );
}
