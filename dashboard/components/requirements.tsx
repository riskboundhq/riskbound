"use client";

import { useActionState } from "react";
import {
  checkRequirements,
  publishRequirements,
  saveRequirements,
  type PeopleState,
} from "@/app/people-actions";
import { StatusText } from "@/components/badges";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Requirements } from "@/lib/types";

// What this organisation requires of an outside agent, and a check of its
// own agent against someone else's requirements (ADR 0045).

const SELECT = "h-8 rounded-lg border border-input bg-transparent px-2 text-sm dark:bg-input/30";

function Problem({ state }: { state: PeopleState }) {
  if (!state.error) return null;
  return (
    <p role="alert" className="text-xs text-destructive">
      {state.error}
    </p>
  );
}

function Tick({ name, on, children }: { name: string; on: boolean; children: React.ReactNode }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" name={name} defaultChecked={on} className="mt-1" />
      <span>{children}</span>
    </label>
  );
}

export function RequirementsForm({ requirements }: { requirements: Requirements }) {
  const [state, action, pending] = useActionState<PeopleState, FormData>(saveRequirements, {});
  const r = requirements.rules;
  return (
    <form action={action} className="grid gap-4" data-testid="requirements">
      <div className="grid gap-2">
        <Tick name="live_policy" on={Boolean(r.live_policy)}>
          Its organisation has a policy live
        </Tick>
        <Tick name="key_bound" on={Boolean(r.key_bound)}>
          The passport was asked for with a key that acts for that agent only
        </Tick>
        <Tick name="bound_keys_only" on={Boolean(r.bound_keys_only)}>
          Its organisation refuses agent keys that are not bound to an agent
        </Tick>
        <Tick name="approved_tools_only" on={Boolean(r.approved_tools_only)}>
          Its organisation lets agents use approved tools only
        </Tick>
        <Tick name="people_only" on={Boolean(r.people_only)}>
          People sign in to its dashboard as themselves
        </Tick>
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        <div className="grid gap-2">
          <Label htmlFor="req-test">Attack test</Label>
          <select
            id="req-test"
            name="attack_test"
            defaultValue={r.attack_test ?? ""}
            className={SELECT}
          >
            <option value="">Not asked</option>
            <option value="run">It ran one</option>
            <option value="holds">The last one held</option>
            <option value="holds_current">The last one held, on the live policy</option>
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="req-age">Attack test no older than, days</Label>
          <Input
            id="req-age"
            name="attack_test_max_age_days"
            inputMode="numeric"
            defaultValue={r.attack_test_max_age_days ?? ""}
            placeholder="Not asked"
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="req-record">Actions checked in 30 days, at least</Label>
          <Input
            id="req-record"
            name="min_decisions_30d"
            inputMode="numeric"
            defaultValue={r.min_decisions_30d ?? ""}
            placeholder="Not asked"
          />
        </div>
      </div>
      <Tick name="enforce" on={requirements.enforce}>
        Refuse a passport that does not meet these
      </Tick>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save requirements"}
        </Button>
        {state.saved && <span className="text-xs text-muted-foreground">Saved.</span>}
      </div>
      <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
        Each rule is read from the passport, so it is a fact Riskbound holds about the agent and its
        organisation at that moment. None is a promise about what the agent will do. Until you tick
        the last box the rules are written down and refuse nobody. Your policy still checks every
        action an admitted agent asks for.
      </p>
      <Problem state={state} />
    </form>
  );
}

export function PublishRequirements({
  requirements,
  link,
}: {
  requirements: Requirements;
  link: string | null;
}) {
  const [state, action, pending] = useActionState<PeopleState, FormData>(publishRequirements, {});
  const shown = requirements.published;
  if (shown) {
    return (
      <div
        className="space-y-3 rounded-xl border border-border bg-card p-5"
        data-testid="requirements-published"
      >
        <p className="text-sm">
          Your requirements are on a public page, as{" "}
          <span className="font-medium">{shown.name}</span>. Anyone with the link can read them, and
          search engines may list the page.
        </p>
        <code className="block font-mono text-xs break-all text-muted-foreground select-all">
          {link ?? shown.id}
        </code>
        <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
          Send it to a supplier whose agent you would admit. On their own Passports page they can
          check their agent against it before they try. The id in it is {shown.id}.
        </p>
        <ConfirmDialog
          trigger={
            <Button size="sm" variant="outline">
              Take them down
            </Button>
          }
          title="Take your requirements down?"
          description="The link stops working at once. The rules themselves stay as they are, and stay enforced if they are."
          confirm="Take them down"
          action={action}
          pending={pending}
        >
          <input type="hidden" name="unpublish" value="true" />
        </ConfirmDialog>
        <Problem state={state} />
      </div>
    );
  }
  return (
    <form
      action={action}
      className="grid gap-3 rounded-xl border border-border bg-card p-5"
      data-testid="requirements-publish"
    >
      <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
        Published, your requirements are on a public page: the name you give and the rules, nothing
        else about you. Search engines may list it. A supplier can then see what you ask before its
        agent connects.
      </p>
      <div className="grid gap-4 md:grid-cols-[1fr_auto] md:items-end">
        <div className="grid gap-2">
          <Label htmlFor="req-name">The name to show with them</Label>
          <Input id="req-name" name="name" required maxLength={80} autoComplete="off" />
        </div>
        <Button type="submit" variant="outline" disabled={pending}>
          {pending ? "Publishing…" : "Publish requirements"}
        </Button>
      </div>
      <Problem state={state} />
    </form>
  );
}

export function CheckRequirements({ agents }: { agents: string[] }) {
  const [state, action, pending] = useActionState<PeopleState, FormData>(checkRequirements, {});
  const check = state.check;
  return (
    <div className="grid gap-4" data-testid="requirements-check">
      <form action={action} className="grid gap-4 md:grid-cols-[2fr_1fr_auto] md:items-end">
        <div className="grid gap-2">
          <Label htmlFor="check-id">Their requirements link or id</Label>
          <Input
            id="check-id"
            name="id"
            required
            placeholder="rbq_…"
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="check-agent">Your agent</Label>
          <select id="check-agent" name="agent" required className={SELECT}>
            {agents.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" variant="outline" disabled={pending}>
          {pending ? "Checking…" : "Check"}
        </Button>
      </form>
      <Problem state={state} />
      {check && (
        <div className="rounded-xl border border-border bg-card p-5">
          <p className="text-sm">
            <span className="font-mono">{check.agent}</span> against the requirements of{" "}
            <span className="font-medium">{check.name}</span>:{" "}
            {check.met ? (
              <StatusText tone="normal">meets all {check.results.length}</StatusText>
            ) : (
              <StatusText tone="stop">
                does not meet {check.results.filter((r) => !r.met).length} of {check.results.length}
              </StatusText>
            )}
          </p>
          <ul className="mt-3 grid gap-2">
            {check.results.map((r) => (
              <li key={r.rule} className="text-sm">
                <StatusText tone={r.met ? "normal" : "stop"}>
                  {r.met ? "Met" : "Not met"}
                </StatusText>
                <span className="ml-2">{r.asks}</span>
                <div className="text-xs text-muted-foreground">Yours: {r.found}</div>
              </li>
            ))}
          </ul>
          <p className="mt-3 max-w-2xl text-xs leading-relaxed text-muted-foreground">
            {check.note} Nothing was sent to {check.name}.
          </p>
        </div>
      )}
    </div>
  );
}
