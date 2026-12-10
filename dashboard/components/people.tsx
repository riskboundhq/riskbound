"use client";

import { useActionState } from "react";
import {
  addPerson,
  newPersonLink,
  removeMyPasskey,
  removePasskey,
  removePerson,
  setPeopleOnly,
  setPersonRole,
  type PeopleState,
} from "@/app/people-actions";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyButton } from "@/components/copy-button";
import { AddAnotherPasskey } from "@/components/passkey";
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
import type { PeopleRule, Person } from "@/lib/types";

// The people of an organisation who sign in as themselves (ADR 0040).

const ROLES = [
  { value: "viewer", label: "Viewer: reads everything except keys" },
  { value: "approver", label: "Approver: also answers approval requests" },
  { value: "admin", label: "Admin: also changes policies, agents, keys and people" },
];

const SELECT = "h-8 rounded-lg border border-input bg-transparent px-2 text-sm dark:bg-input/30";
const DANGER = "text-[#ef8597] hover:text-[#ef8597]";

function Problem({ state }: { state: PeopleState }) {
  if (!state.error) return null;
  return (
    <p role="alert" className="text-xs text-destructive">
      {state.error}
    </p>
  );
}

// A link just made. Emailed on a hosted service, and then nobody else sees
// it. Otherwise shown this once, for an admin to hand to the person.
function MadeLink({ link }: { link: NonNullable<PeopleState["link"]> }) {
  if (link.emailed || !link.url) {
    return (
      <p
        role="status"
        className="rounded-md border border-border p-4 text-sm"
        data-testid="link-sent"
      >
        A link was emailed to {link.name}. It works once, until {dateTime(link.expiresAt)}.
      </p>
    );
  }
  return (
    <div role="status" className="grid gap-2 rounded-md border border-amber-400/40 p-4">
      <p className="text-sm">
        <span className="text-muted-foreground">Link for</span> {link.name}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <code
          data-testid="person-link"
          className="min-w-0 flex-1 rounded bg-muted px-2 py-1.5 font-mono text-xs break-all select-all"
        >
          {link.url}
        </code>
        <CopyButton value={link.url} />
      </div>
      <p className="text-xs text-muted-foreground">
        Send it to {link.name} yourself, over a channel you trust. Whoever opens it first adds a
        passkey as {link.name}. It works once, until {dateTime(link.expiresAt)}, and is not shown
        again.
      </p>
    </div>
  );
}

export function AddPersonForm() {
  const [state, action, pending] = useActionState<PeopleState, FormData>(addPerson, {});
  return (
    <div className="grid gap-4">
      <form action={action} className="grid gap-4 md:grid-cols-[1fr_1fr_1fr_auto] md:items-end">
        <div className="grid gap-2">
          <Label htmlFor="person-name">Name</Label>
          <Input id="person-name" name="name" required maxLength={80} autoComplete="off" />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="person-email">Email</Label>
          <Input
            id="person-email"
            name="email"
            type="email"
            required
            maxLength={254}
            autoComplete="off"
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="person-role">Role</Label>
          <select id="person-role" name="role" defaultValue="viewer" className={SELECT}>
            {ROLES.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? "Adding…" : "Add person"}
        </Button>
      </form>
      <Problem state={state} />
      {state.link && <MadeLink link={state.link} />}
    </div>
  );
}

function RoleSelect({ person }: { person: Person }) {
  const [state, action, pending] = useActionState<PeopleState, FormData>(setPersonRole, {});
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="id" value={person.id} />
      <select
        name="role"
        aria-label={`Role of ${person.name}`}
        defaultValue={person.role}
        disabled={pending}
        className={SELECT}
        // A change of role signs the person out, so it is sent at once and
        // the row shows the new role when the page comes back.
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
      >
        <option value="viewer">Viewer</option>
        <option value="approver">Approver</option>
        <option value="admin">Admin</option>
      </select>
      <Problem state={state} />
    </form>
  );
}

function PersonActions({ person }: { person: Person }) {
  const [linkState, linkAction, linking] = useActionState<PeopleState, FormData>(newPersonLink, {});
  const [removeState, removeAction, removing] = useActionState<PeopleState, FormData>(
    removePerson,
    {},
  );
  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex flex-wrap justify-end gap-2">
        <form action={linkAction}>
          <input type="hidden" name="id" value={person.id} />
          <input type="hidden" name="name" value={person.name} />
          <Button type="submit" size="sm" variant="outline" disabled={linking}>
            {linking ? "Making…" : "New link"}
          </Button>
        </form>
        <ConfirmDialog
          trigger={
            <Button size="sm" variant="outline" className={DANGER}>
              Remove
            </Button>
          }
          title={`Remove ${person.name}?`}
          description="They are signed out everywhere at once and their passkeys stop working. What they did stays on the record under their name."
          confirm="Remove person"
          destructive
          action={removeAction}
          pending={removing}
        >
          <input type="hidden" name="id" value={person.id} />
        </ConfirmDialog>
      </div>
      <Problem state={linkState} />
      <Problem state={removeState} />
      {linkState.link && (
        <div className="w-full max-w-md text-left">
          <MadeLink link={linkState.link} />
        </div>
      )}
    </div>
  );
}

function RemovePasskey({ id, label, own }: { id: string; label: string; own: boolean }) {
  const [state, action, pending] = useActionState<PeopleState, FormData>(
    own ? removeMyPasskey : removePasskey,
    {},
  );
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <ConfirmDialog
        trigger={
          <Button size="sm" variant="outline" className={DANGER}>
            Remove
          </Button>
        }
        title={`Remove the passkey "${label}"?`}
        description={
          own
            ? "It stops working at once, and you are signed out on every device. Sign in again with a passkey you keep."
            : "It stops working at once, and the person is signed out on every device."
        }
        confirm="Remove passkey"
        destructive
        action={action}
        pending={pending}
      >
        <input type="hidden" name="id" value={id} />
      </ConfirmDialog>
      <Problem state={state} />
    </span>
  );
}

function passkeysOf(person: Person): string {
  const n = person.passkeys.length;
  if (n === 0) return person.linkWaiting ? "None yet. A link is waiting" : "None. Make a new link";
  return `${n} passkey${n === 1 ? "" : "s"}`;
}

function lastUsed(person: Person): string {
  const times = person.passkeys.map((k) => k.lastUsedAt).filter((t): t is string => t !== null);
  if (times.length === 0) return "Never";
  return dateTime(times.sort().at(-1)!);
}

export function PeopleTable({ people }: { people: Person[] }) {
  return (
    <Table data-testid="people">
      <TableHeader>
        <TableRow>
          <TableHead>Person</TableHead>
          <TableHead>Role</TableHead>
          <TableHead>Passkeys</TableHead>
          <TableHead>Last signed in</TableHead>
          <TableHead className="text-right">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {people.map((p) => (
          <TableRow key={p.id}>
            <TableCell>
              <div>{p.name}</div>
              <div className="text-xs text-muted-foreground">{p.email}</div>
            </TableCell>
            <TableCell>
              <RoleSelect person={p} />
            </TableCell>
            <TableCell className="text-sm">{passkeysOf(p)}</TableCell>
            <TableCell className="text-sm">{lastUsed(p)}</TableCell>
            <TableCell className="text-right">
              <PersonActions person={p} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

// The signed-in person's own passkeys.
export function MyPasskeys({ me }: { me: Person }) {
  return (
    <div className="grid gap-4" data-testid="my-passkeys">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Device</TableHead>
            <TableHead>Added</TableHead>
            <TableHead>Last used</TableHead>
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {me.passkeys.map((k) => (
            <TableRow key={k.id}>
              <TableCell>{k.label ?? "Passkey"}</TableCell>
              <TableCell className="text-sm">{dateTime(k.createdAt)}</TableCell>
              <TableCell className="text-sm">
                {k.lastUsedAt ? dateTime(k.lastUsedAt) : "Never"}
              </TableCell>
              <TableCell className="text-right">
                {me.passkeys.length > 1 && (
                  <RemovePasskey id={k.id} label={k.label ?? "Passkey"} own />
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <AddAnotherPasskey />
      <p className="text-xs leading-relaxed text-muted-foreground">
        Add one on each device you sign in from, so that losing a device does not lock you out. If
        you lose them all, an admin makes you a new link.
      </p>
    </div>
  );
}

export function PeopleRuleBox({ rule, person }: { rule: PeopleRule; person: boolean }) {
  const [state, action, pending] = useActionState<PeopleState, FormData>(setPeopleOnly, {});
  const admins = rule.adminsWhoCanSignIn;
  return (
    <div
      className="space-y-4 rounded-xl border border-border bg-card p-5"
      data-testid="people-rule"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl space-y-2">
          <p className="text-sm">
            {rule.on
              ? "People sign in to the dashboard as themselves. An admin key does not."
              : "An admin key still signs in to the dashboard, under any name its holder types."}
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            With this on, the dashboard refuses an admin key, an approval must come from a signed-in
            person or a Slack approver, and only a signed-in person can make keys. Admin keys keep
            working for machines. {admins} admin{admins === 1 ? "" : "s"} can sign in with a passkey
            today.
          </p>
          {!person && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              You are signed in with an admin key, so you cannot change this. Add yourself as a
              person, sign in with your passkey, and change it then.
            </p>
          )}
        </div>
        {person &&
          (rule.on ? (
            <ConfirmDialog
              trigger={
                <Button size="sm" variant="outline">
                  Let admin keys sign in again
                </Button>
              }
              title="Let admin keys sign in again?"
              description="Anyone who holds an admin key can then sign in to the dashboard under any name, and answer approvals."
              confirm="Let admin keys sign in"
              destructive
              action={action}
              pending={pending}
            >
              <input type="hidden" name="on" value="false" />
            </ConfirmDialog>
          ) : (
            <ConfirmDialog
              trigger={
                <Button size="sm" variant="outline">
                  People only
                </Button>
              }
              title="Sign in as people only?"
              description="Anyone signed in to the dashboard with an admin key is sent back to the sign-in page. Make sure every person who needs the dashboard has been added and has a passkey."
              confirm="People only"
              action={action}
              pending={pending}
            >
              <input type="hidden" name="on" value="true" />
            </ConfirmDialog>
          ))}
      </div>
      <Problem state={state} />
    </div>
  );
}
