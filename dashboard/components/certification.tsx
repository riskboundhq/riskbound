"use client";

import { useActionState } from "react";
import {
  issueCertificate,
  listCertificate,
  withdrawCertificate,
  type ActionState,
} from "@/app/actions";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// The forms of the Certification page (ADR 0049). The backend decides
// everything: whether the standard is met, and who may ask.

function Problem({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {text}
    </p>
  );
}

export function IssueCertificate({ suggested }: { suggested: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(issueCertificate, {});
  return (
    <form action={action} className="grid max-w-md gap-3" data-testid="issue-certificate">
      <div className="grid gap-2">
        <Label htmlFor="certificate-name">Name on the certificate</Label>
        <Input
          id="certificate-name"
          name="name"
          required
          minLength={2}
          maxLength={80}
          defaultValue={suggested}
        />
        <p className="text-xs text-muted-foreground">
          Shown on a public page, with the domain of your email address beside it.
        </p>
      </div>
      <Problem text={state.error} />
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Issuing…" : "Issue the certificate"}
        </Button>
      </div>
    </form>
  );
}

export function ListCertificate({ listed, lapsed }: { listed: boolean; lapsed: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(listCertificate, {});
  return (
    <form action={action} className="grid gap-2" data-testid="list-certificate">
      <input type="hidden" name="on" value={listed ? "false" : "true"} />
      <p className="text-sm">
        {listed
          ? "Your certificate is in the public directory."
          : "Your certificate is not in the public directory."}
      </p>
      <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
        The directory is a public page that search engines may list. Listing is your choice, and you
        can undo it. A certificate that lapses is taken out, and is not put back by itself.
      </p>
      <Problem text={state.error} />
      <div>
        <Button type="submit" size="sm" variant="outline" disabled={pending || (lapsed && !listed)}>
          {listed ? "Take it out of the directory" : "Put it in the directory"}
        </Button>
      </div>
    </form>
  );
}

export function WithdrawCertificate() {
  const [state, action, pending] = useActionState<ActionState, FormData>(withdrawCertificate, {});
  return (
    <div className="grid gap-2">
      <Problem text={state.error} />
      <ConfirmDialog
        title="Withdraw the certificate?"
        description="Its public page and its badge stop working at once. You can ask for a new certificate later, with a new link."
        confirm="Withdraw"
        destructive
        action={action}
        pending={pending}
        trigger={
          <Button type="button" size="sm" variant="outline">
            Withdraw the certificate
          </Button>
        }
      >
        <input type="hidden" name="confirmed" value="yes" />
      </ConfirmDialog>
    </div>
  );
}
