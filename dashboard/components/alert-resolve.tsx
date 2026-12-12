"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions";
import { resolveAlert } from "@/app/actions/alerts";
import { Button } from "@/components/ui/button";

export function ResolveAlert({ id }: { id: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(resolveAlert, {});
  return (
    <form action={action} className="flex shrink-0 flex-col gap-2 lg:items-end">
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="outline" size="lg" disabled={pending} className="px-4">
        Resolve
      </Button>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </form>
  );
}
