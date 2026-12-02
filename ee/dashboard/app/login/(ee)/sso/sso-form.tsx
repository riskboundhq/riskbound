"use client";

// Enterprise: commercial licence, see ee/LICENSE.

import { useActionState } from "react";
import type { ActionState } from "@/app/actions";
import { signInWithSso } from "@/lib/ee/sso-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function SsoForm() {
  const [state, action, pending] = useActionState<ActionState, FormData>(signInWithSso, {});
  return (
    <form action={action} className="mt-6 grid gap-4">
      <div className="grid gap-2">
        <Label htmlFor="organisation">Organisation</Label>
        <Input
          id="organisation"
          name="organisation"
          autoComplete="organization"
          spellCheck={false}
          required
          maxLength={60}
        />
        <p className="text-xs text-muted-foreground">
          The sign-in name your admin set up, for example acme.
        </p>
      </div>
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Opening…" : "Sign in with SSO"}
      </Button>
    </form>
  );
}
