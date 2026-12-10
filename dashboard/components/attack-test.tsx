"use client";

import { useActionState } from "react";
import { publishAttackTest, runAttackTest, type ActionState } from "@/app/actions";
import { Button } from "@/components/ui/button";

export function RunAttackTest({ first }: { first: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(runAttackTest, {});
  return (
    <form action={action} className="flex items-center gap-3">
      {state.error && (
        <span role="alert" className="text-xs text-destructive">
          {state.error}
        </span>
      )}
      <Button type="submit" disabled={pending}>
        {pending ? "Running" : first ? "Run the attack test" : "Run it again"}
      </Button>
    </form>
  );
}

// Shows a report to people outside, or takes it down. Only offered for a
// report where nothing that must pass failed.
export function PublishAttackTest({
  id,
  published,
  link,
}: {
  id: string;
  published: { id: string; name: string } | null;
  link: string | null;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(publishAttackTest, {});
  if (published) {
    return (
      <form action={action} className="space-y-3" data-testid="attack-published">
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="unpublish" value="true" />
        <p className="text-sm">
          Shown to anyone who holds the link, as{" "}
          <span className="font-medium">{published.name}</span>.
        </p>
        {link && <p className="font-mono text-xs break-all text-muted-foreground">{link}</p>}
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          Take it down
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
    <form action={action} className="space-y-3" data-testid="attack-publish">
      <input type="hidden" name="id" value={id} />
      <label className="block space-y-1.5">
        <span className="text-xs text-muted-foreground">
          The name to show with it, such as your company or product
        </span>
        <input
          name="name"
          required
          minLength={2}
          maxLength={80}
          autoComplete="off"
          className="block h-9 w-full max-w-sm rounded-md border border-border bg-background px-3 text-sm"
        />
      </label>
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        {pending ? "Publishing" : "Show this report to others"}
      </Button>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </form>
  );
}
