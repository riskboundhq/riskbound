"use client";

import { useActionState, useState } from "react";
import { addIncidentItem, openIncident, setIncidentStatus, type ActionState } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// The forms of the Incidents pages (ADR 0050).

function Problem({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {text}
    </p>
  );
}

const area =
  "min-h-20 w-full rounded-xl border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring";

export function OpenIncident({ decision }: { decision?: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(openIncident, {});
  return (
    <form action={action} className="grid max-w-xl gap-3" data-testid="open-incident">
      <div className="grid gap-2">
        <Label htmlFor="incident-title">What went wrong</Label>
        <Input id="incident-title" name="title" required minLength={3} maxLength={200} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="incident-summary">What is known so far</Label>
        <textarea id="incident-summary" name="summary" maxLength={4000} className={area} />
        <p className="text-xs text-muted-foreground">
          Your own words. They are kept with the incident and never put in the signed record.
        </p>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="incident-decision">The decision it started from</Label>
        <Input
          id="incident-decision"
          name="decision"
          defaultValue={decision ?? ""}
          spellCheck={false}
          placeholder="A decision's id, if there is one"
        />
      </div>
      <Problem text={state.error} />
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Opening…" : "Open the incident"}
        </Button>
      </div>
    </form>
  );
}

const KINDS = [
  { value: "note", label: "A note" },
  { value: "cost", label: "A cost" },
  { value: "decision", label: "A decision" },
  { value: "loss", label: "A recorded loss" },
] as const;

export function AddToIncident({ id }: { id: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(addIncidentItem, {});
  const [kind, setKind] = useState<(typeof KINDS)[number]["value"]>("note");
  return (
    <form action={action} className="grid max-w-xl gap-3" data-testid="add-to-incident">
      <input type="hidden" name="id" value={id} />
      <div className="grid gap-2">
        <Label htmlFor="incident-kind">Add</Label>
        <select
          id="incident-kind"
          name="kind"
          value={kind}
          onChange={(e) => setKind(e.target.value as typeof kind)}
          className="h-10 rounded-xl border border-input bg-transparent px-3 text-sm"
        >
          {KINDS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
      </div>
      {(kind === "decision" || kind === "loss") && (
        <div className="grid gap-2">
          <Label htmlFor="incident-ref">
            {kind === "decision" ? "The decision's id" : "The loss's id"}
          </Label>
          <Input id="incident-ref" name="ref" required spellCheck={false} />
        </div>
      )}
      {kind === "cost" && (
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="grid gap-2">
            <Label htmlFor="incident-cost-kind">For</Label>
            <select
              id="incident-cost-kind"
              name="cost_kind"
              className="h-10 rounded-xl border border-input bg-transparent px-3 text-sm"
            >
              <option value="response">Responding</option>
              <option value="remediation">Putting it right</option>
              <option value="compensation">Compensation</option>
              <option value="legal">Legal</option>
              <option value="other">Something else</option>
            </select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="incident-amount">Amount</Label>
            <Input id="incident-amount" name="amount" inputMode="decimal" required />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="incident-currency">Currency</Label>
            <Input
              id="incident-currency"
              name="currency"
              defaultValue="USD"
              maxLength={8}
              required
            />
          </div>
        </div>
      )}
      {(kind === "note" || kind === "cost") && (
        <div className="grid gap-2">
          <Label htmlFor="incident-text">{kind === "note" ? "The note" : "What it was for"}</Label>
          <textarea
            id="incident-text"
            name="text"
            required={kind === "note"}
            maxLength={4000}
            className={area}
          />
        </div>
      )}
      <Problem text={state.error} />
      <div>
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Adding…" : "Add to the incident"}
        </Button>
      </div>
    </form>
  );
}

export function IncidentStatus({ id, open }: { id: string; open: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(setIncidentStatus, {});
  return (
    <form action={action} className="grid gap-2">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="to" value={open ? "close" : "reopen"} />
      <Problem text={state.error} />
      <div>
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          {open ? "Close the incident" : "Reopen the incident"}
        </Button>
      </div>
    </form>
  );
}
