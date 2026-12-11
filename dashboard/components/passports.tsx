"use client";

import { useActionState } from "react";
import {
  admitOrg,
  removeAdmittedOrg,
  setPassportAdmission,
  type PeopleState,
} from "@/app/people-actions";
import { StatusText } from "@/components/badges";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { dateTime } from "@/lib/format";
import type { PassportAdmission } from "@/lib/types";

// Who this organisation admits on a passport (ADR 0041).

const DANGER = "text-[#ef8597] hover:text-[#ef8597]";

// Why a passport was not admitted, in words.
const REASONS: Record<string, string> = {
  expired: "It had run out",
  not_yet_valid: "It was dated in the future",
  wrong_audience: "It was made for another place",
  holder_stopped: "Its agent was stopped by its own organisation",
  not_admitting: "You were admitting nobody",
  org_not_listed: "Its organisation is not on your list",
  requirements_not_met: "It did not meet your requirements",
  malformed: "It could not be read",
};

function Problem({ state }: { state: PeopleState }) {
  if (!state.error) return null;
  return (
    <p role="alert" className="text-xs text-destructive">
      {state.error}
    </p>
  );
}

export function AdmissionBox({ admission }: { admission: PassportAdmission }) {
  const [state, action, pending] = useActionState<PeopleState, FormData>(setPassportAdmission, {});
  const on = admission.mode === "listed";
  const n = admission.orgs.length;
  return (
    <div className="space-y-4 rounded-xl border border-border bg-card p-5" data-testid="admission">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl space-y-2">
          <p className="text-sm">
            {on
              ? `Agents of the ${n} organisation${n === 1 ? "" : "s"} you listed are admitted on a passport.`
              : "No outside agent is admitted."}
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            A passport only gets an agent to your gateway. Every action it asks for is still checked
            by your policy, which can read the passport as context.passport, and is recorded here
            with the organisation it came from.
          </p>
        </div>
        {on ? (
          <ConfirmDialog
            trigger={
              <Button size="sm" variant="outline">
                Admit nobody
              </Button>
            }
            title="Admit nobody?"
            description="Every outside agent is refused from now on, and open sessions close within a minute. Your list is kept."
            confirm="Admit nobody"
            destructive
            action={action}
            pending={pending}
          >
            <input type="hidden" name="mode" value="none" />
          </ConfirmDialog>
        ) : (
          <form action={action}>
            <input type="hidden" name="mode" value="listed" />
            <Button type="submit" size="sm" variant="outline" disabled={pending}>
              Admit the organisations I list
            </Button>
          </form>
        )}
      </div>
      <Problem state={state} />
    </div>
  );
}

export function AdmitOrgForm() {
  const [state, action, pending] = useActionState<PeopleState, FormData>(admitOrg, {});
  return (
    <div className="grid gap-3">
      <form action={action} className="grid gap-4 md:grid-cols-[1fr_1fr_auto] md:items-end">
        <div className="grid gap-2">
          <Label htmlFor="org-id">Their organisation id</Label>
          <Input
            id="org-id"
            name="org_id"
            required
            maxLength={24}
            placeholder="org_…"
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="org-label">Your name for them</Label>
          <Input id="org-label" name="label" required maxLength={80} autoComplete="off" />
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? "Adding…" : "Add to the list"}
        </Button>
      </form>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Ask them for the id on their own Passports page, over a channel you trust. The name a
        passport carries is what an organisation calls itself, and nobody checked it. The id is what
        you are trusting.
      </p>
      <Problem state={state} />
    </div>
  );
}

function RemoveOrg({ orgId, label }: { orgId: string; label: string }) {
  const [state, action, pending] = useActionState<PeopleState, FormData>(removeAdmittedOrg, {});
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <ConfirmDialog
        trigger={
          <Button size="sm" variant="outline" className={DANGER}>
            Remove
          </Button>
        }
        title={`Stop admitting ${label}?`}
        description="Their agents are refused from now on. An action already asked for with one of their passports is blocked, and open sessions close within a minute."
        confirm="Remove from the list"
        destructive
        action={action}
        pending={pending}
      >
        <input type="hidden" name="org_id" value={orgId} />
      </ConfirmDialog>
      <Problem state={state} />
    </span>
  );
}

export function AdmittedOrgs({ admission }: { admission: PassportAdmission }) {
  return (
    <Table data-testid="admitted-orgs">
      <TableHeader>
        <TableRow>
          <TableHead>Organisation</TableHead>
          <TableHead>Id</TableHead>
          <TableHead>Added</TableHead>
          <TableHead className="text-right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {admission.orgs.map((o) => (
          <TableRow key={o.orgId}>
            <TableCell>{o.label}</TableCell>
            <TableCell className="font-mono text-xs">{o.orgId}</TableCell>
            <TableCell className="text-sm">
              {dateTime(o.addedAt)}
              <div className="text-xs text-muted-foreground">{o.addedBy}</div>
            </TableCell>
            <TableCell className="text-right">
              <RemoveOrg orgId={o.orgId} label={o.label} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function PassportsSeen({ admission }: { admission: PassportAdmission }) {
  const labels = new Map(admission.orgs.map((o) => [o.orgId, o.label]));
  return (
    <Table data-testid="passports-seen">
      <TableHeader>
        <TableRow>
          <TableHead>First shown</TableHead>
          <TableHead>Organisation</TableHead>
          <TableHead>Agent</TableHead>
          <TableHead>Answer</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {admission.seen.map((s) => (
          <TableRow key={s.passportId}>
            <TableCell className="text-sm">{dateTime(s.firstSeenAt)}</TableCell>
            <TableCell>
              {labels.get(s.orgId) ?? `Calls itself "${s.orgName}"`}
              <div className="font-mono text-xs text-muted-foreground">{s.orgId}</div>
            </TableCell>
            <TableCell className="font-mono text-sm">{s.agent}</TableCell>
            <TableCell>
              {s.admitted ? (
                <StatusText tone="normal">Admitted</StatusText>
              ) : (
                <StatusText tone="stop">
                  Refused. {REASONS[s.reason ?? ""] ?? s.reason ?? "No reason given"}
                </StatusText>
              )}
              {!s.admitted && s.unmet && s.unmet.length > 0 && (
                <div className="font-mono text-xs text-muted-foreground">{s.unmet.join(", ")}</div>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
