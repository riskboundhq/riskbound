"use client";

import Link from "next/link";
import { useActionState } from "react";
import {
  forgotPassword,
  joinWithPassword,
  passwordSignIn,
  setMyPassword,
  type PasswordState,
} from "@/app/people-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// A password, beside a passkey (ADR 0046). The backend checks every
// password; these forms only carry it there.

const MIN = 12;

function Problem({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {text}
    </p>
  );
}

export function PasswordSignIn() {
  const [state, action, pending] = useActionState<PasswordState, FormData>(passwordSignIn, {});
  return (
    <form action={action} className="mt-6 grid gap-4" data-testid="password-sign-in">
      <div className="grid gap-2">
        <Label htmlFor="email">Email address</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          required
          maxLength={254}
          defaultValue={state.email ?? ""}
          key={state.email ?? ""}
        />
      </div>
      <div className="grid gap-2">
        <div className="flex items-baseline justify-between">
          <Label htmlFor="password">Password</Label>
          <Link
            href="/forgot"
            className="text-xs text-muted-foreground underline underline-offset-4"
          >
            Forgot it?
          </Link>
        </div>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          maxLength={200}
        />
      </div>
      <Problem text={state.error} />
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Checking…" : "Sign in"}
      </Button>
    </form>
  );
}

function NewPasswordFields() {
  return (
    <>
      <div className="grid gap-2">
        <Label htmlFor="new-password">Password</Label>
        <Input
          id="new-password"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={MIN}
          maxLength={200}
        />
        <p className="text-xs text-muted-foreground">
          At least {MIN} characters. A few words you can remember work well.
        </p>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="again">The same password again</Label>
        <Input
          id="again"
          name="again"
          type="password"
          autoComplete="new-password"
          required
          minLength={MIN}
          maxLength={200}
        />
      </div>
    </>
  );
}

export function JoinWithPassword({ token }: { token: string }) {
  const [state, action, pending] = useActionState<PasswordState, FormData>(joinWithPassword, {});
  return (
    <form action={action} className="mt-4 grid gap-4" data-testid="join-password">
      <input type="hidden" name="token" value={token} />
      <NewPasswordFields />
      <Problem text={state.error} />
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Saving…" : "Set the password and sign in"}
      </Button>
    </form>
  );
}

export function ForgotForm({ byEmail }: { byEmail: boolean }) {
  const [state, action, pending] = useActionState<PasswordState, FormData>(forgotPassword, {});
  if (!byEmail) {
    return (
      <p className="mt-4 text-sm text-muted-foreground" data-testid="forgot-no-email">
        This Riskbound server does not send email. Ask an admin of your organisation to make you a
        new link on the People page. With it you set a new password.
      </p>
    );
  }
  if (state.done) {
    return (
      <p role="status" className="mt-4 text-sm" data-testid="forgot-done">
        If {state.email} is a person here, a link is on its way to that address. It works once, for
        24 hours. Nothing is sent to an address we do not know.
      </p>
    );
  }
  return (
    <form action={action} className="mt-6 grid gap-4" data-testid="forgot-form">
      <div className="grid gap-2">
        <Label htmlFor="email">Email address</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          required
          maxLength={254}
          defaultValue={state.email ?? ""}
        />
      </div>
      <Problem text={state.error} />
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Sending…" : "Email me a link"}
      </Button>
    </form>
  );
}

export function MyPassword({ has }: { has: boolean }) {
  const [state, action, pending] = useActionState<PasswordState, FormData>(setMyPassword, {});
  return (
    <form action={action} className="grid max-w-sm gap-4" data-testid="my-password">
      <p className="text-sm text-muted-foreground">
        {has
          ? "You have a password. Changing it signs out your other browsers."
          : "You have no password yet. Set one to sign in with your email address as well as a passkey."}
      </p>
      {has && (
        <div className="grid gap-2">
          <Label htmlFor="current">Current password</Label>
          <Input
            id="current"
            name="current"
            type="password"
            autoComplete="current-password"
            required
            maxLength={200}
          />
        </div>
      )}
      <NewPasswordFields />
      <Problem text={state.error} />
      {state.done && (
        <p role="status" className="text-sm">
          Your password is saved.
        </p>
      )}
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : has ? "Change password" : "Set password"}
        </Button>
      </div>
    </form>
  );
}
