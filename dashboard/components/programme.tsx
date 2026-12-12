"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions";
import {
  claimUnderProgramme,
  enrolInProgramme,
  leaveProgramme,
  withdrawProgrammeClaim,
} from "@/app/actions/programme";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Problem } from "@/components/problem";
import { SELECT_TALL_CLASS } from "@/components/ui/field-classes";

// The forms of the cover programme page (ADR 0052).

export function EnrolForm({
  version,
  termsUrl,
  provider,
}: {
  version: string;
  termsUrl: string;
  provider: string;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(enrolInProgramme, {});
  return (
    <form action={action} className="grid max-w-xl gap-3" data-testid="programme-enrol">
      <input type="hidden" name="version" value={version} />
      <label className="flex items-start gap-3 text-sm leading-relaxed">
        <input type="checkbox" name="accept" className="mt-1" required />
        <span>
          I have read{" "}
          <a
            href={termsUrl}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-4"
          >
            the terms, version {version}
          </a>
          , and accept them with {provider} for this organisation.
        </span>
      </label>
      <Problem text={state.error} />
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Joining…" : "Join the programme"}
        </Button>
      </div>
    </form>
  );
}

export function ClaimForm({
  incidents,
  currency,
}: {
  incidents: { id: string; title: string }[];
  currency: string;
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(claimUnderProgramme, {});
  return (
    <form action={action} className="grid max-w-xl gap-3" data-testid="programme-claim">
      <div className="grid gap-2">
        <Label htmlFor="claim-incident">The incident</Label>
        <select id="claim-incident" name="incident" required className={SELECT_TALL_CLASS}>
          <option value="">Choose an incident</option>
          {incidents.map((i) => (
            <option key={i.id} value={i.id}>
              {i.title}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="claim-amount">Amount claimed, {currency}</Label>
        <Input id="claim-amount" name="amount" inputMode="decimal" required />
      </div>
      <Problem text={state.error} />
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Putting it in…" : "Put the claim in"}
        </Button>
      </div>
    </form>
  );
}

export function WithdrawClaim({ id }: { id: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(
    withdrawProgrammeClaim,
    {},
  );
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <Problem text={state.error} />
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        Withdraw
      </Button>
    </form>
  );
}

export function LeaveProgramme() {
  const [state, action, pending] = useActionState<ActionState, FormData>(leaveProgramme, {});
  return (
    <form action={action} className="grid gap-2">
      <Problem text={state.error} />
      <div>
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          Leave the programme
        </Button>
      </div>
    </form>
  );
}
