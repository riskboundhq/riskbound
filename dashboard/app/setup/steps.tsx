"use client";

import Link from "next/link";
import { useActionState } from "react";
import type { ActionState } from "@/app/actions";
import { setupAgentKey, type KeyState } from "@/app/actions/keys";
import { loadStarterPolicy } from "@/app/actions/policies";
import { NewKey } from "@/components/new-key";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// Stays mounted when the step turns done, so the key just made is still on
// screen to copy.
export function AgentKeyStep({ done }: { done: boolean }) {
  const [state, action, pending] = useActionState<KeyState, FormData>(setupAgentKey, {});
  if (state.created) {
    return (
      <div className="grid gap-3">
        <NewKey name={state.created.name} value={state.created.key} />
        <p className="text-sm text-muted-foreground">
          Give it to your agent code as <code className="font-mono text-xs">RISKBOUND_API_KEY</code>
          .
        </p>
      </div>
    );
  }
  if (done) {
    return (
      <p className="text-sm text-muted-foreground">
        An agent key exists. Make more, or revoke one, on the{" "}
        <Link href="/keys" className="underline underline-offset-4">
          Keys
        </Link>{" "}
        page.
      </p>
    );
  }
  return (
    <form action={action} className="grid gap-3">
      <p className="text-sm text-muted-foreground">
        Registers the agent, with the limits from the refunds example ($2,000 a day, 30 actions a
        minute), and makes a key its code uses to ask Riskbound.
      </p>
      <div className="grid gap-2">
        <Label htmlFor="agent">Agent</Label>
        <Input
          id="agent"
          name="agent"
          defaultValue="support-bot"
          required
          maxLength={120}
          spellCheck={false}
        />
      </div>
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      <Button type="submit" disabled={pending} className="justify-self-start">
        {pending ? "Making…" : "Make agent key"}
      </Button>
    </form>
  );
}

export function PolicyStep({ done }: { done: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(loadStarterPolicy, {});
  if (done) {
    return (
      <p className="text-sm text-muted-foreground">
        A policy is live. Change it on the{" "}
        <Link href="/policies" className="underline underline-offset-4">
          Policies
        </Link>{" "}
        page.
      </p>
    );
  }
  return (
    <form action={action} className="grid gap-3">
      <p className="text-sm text-muted-foreground">
        The refunds policy: up to $100 runs, up to $500 waits for a person, more is blocked. It is
        stored as a new version and made live.
      </p>
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      <Button type="submit" disabled={pending} className="justify-self-start">
        {pending ? "Loading…" : "Load starter policy"}
      </Button>
    </form>
  );
}
