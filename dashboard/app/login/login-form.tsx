"use client";

import { useActionState, useState } from "react";
import { signIn, type ActionState } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// `next` is where to go after signing in. Only the first-run page uses it.
export function LoginForm({ next }: { next?: "/setup" }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(signIn, {});
  const [actor, setActor] = useState("");
  return (
    <form action={action} className="mt-6 grid gap-4">
      {next && <input type="hidden" name="next" value={next} />}
      <div className="grid gap-2">
        <Label htmlFor="actor">Your name</Label>
        {/* Controlled, so a failed attempt keeps the name. React resets the
            rest of the form after an action, which clears the key. */}
        <Input
          id="actor"
          name="actor"
          autoComplete="name"
          required
          maxLength={200}
          value={actor}
          onChange={(e) => setActor(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">Recorded on every approval and stop action.</p>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="apiKey">Admin API key</Label>
        <Input
          id="apiKey"
          name="apiKey"
          type="password"
          autoComplete="off"
          spellCheck={false}
          required
        />
      </div>
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Checking…" : "Sign in with the key"}
      </Button>
    </form>
  );
}
