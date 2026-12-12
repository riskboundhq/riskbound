"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { acceptInvite, type AcceptState } from "./actions";

export function InviteForm({ token, company }: { token: string; company: string }) {
  const [state, action, pending] = useActionState<AcceptState, FormData>(acceptInvite, {});
  const [organisation, setOrganisation] = useState(company);
  const [actor, setActor] = useState("");

  return (
    <form action={action} className="mt-6 grid gap-4">
      <input type="hidden" name="token" value={token} />
      <div className="grid gap-2">
        <Label htmlFor="organisation">Organisation name</Label>
        <Input
          id="organisation"
          name="organisation"
          autoComplete="organization"
          required
          maxLength={200}
          value={organisation}
          onChange={(e) => setOrganisation(e.target.value)}
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="actor">Your name</Label>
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
        <Label htmlFor="password">Choose a password</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          maxLength={200}
        />
        <p className="text-xs text-muted-foreground">
          At least 12 characters. You sign in with your email address and this password.
        </p>
      </div>
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Creating…" : "Create your organisation"}
      </Button>
    </form>
  );
}
