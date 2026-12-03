"use client";

import { useActionState, useState } from "react";
import { resolveApproval, type ActionState } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function ApprovalActions({ id }: { id: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(resolveApproval, {});
  const [note, setNote] = useState("");

  return (
    <form action={action} className="flex shrink-0 flex-col gap-2 lg:items-end">
      <input type="hidden" name="id" value={id} />
      <div className="flex w-full flex-wrap gap-2 sm:justify-end">
        <Input
          name="note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Note (optional)"
          aria-label="Note"
          className="h-9 w-full rounded-lg sm:w-52"
          maxLength={500}
        />
        <Button
          type="submit"
          name="decision"
          value="reject"
          variant="outline"
          size="lg"
          disabled={pending}
          className="px-4"
        >
          Reject
        </Button>
        <Button
          type="submit"
          name="decision"
          value="approve"
          size="lg"
          disabled={pending}
          className="bg-foreground px-4 text-background hover:bg-foreground/85"
        >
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
