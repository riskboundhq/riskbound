"use client";

import { useActionState } from "react";
import { listAttackTest, publishAttackTest, runAttackTest, type ActionState } from "@/app/actions";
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
          Shown on a public page, as <span className="font-medium">{published.name}</span>. Anyone
          with the link can read it, and search engines may list it.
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

// Whether the published report is in the public list (ADR 0045). Separate
// from publishing: a link is for the people you send it to, the list is for
// everyone.
export function ListAttackTest({ id, listed }: { id: string; listed: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(listAttackTest, {});
  return (
    <form
      action={action}
      className="space-y-3 border-t border-border pt-4"
      data-testid="attack-list"
    >
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="on" value={listed ? "false" : "true"} />
      <p className="text-sm">
        {listed
          ? "This report is in the public list of attack tests."
          : "This report is not in the public list. Only people you send the link to can find it."}
      </p>
      <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
        The list shows the name you gave, the date and the totals, to anyone, with a link to this
        report. It also says when your live policy is no longer the one that was tested. One report
        of yours is listed at a time. Being listed is not a certification.
      </p>
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        {listed ? "Take it off the list" : "Add it to the public list"}
      </Button>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
    </form>
  );
}
