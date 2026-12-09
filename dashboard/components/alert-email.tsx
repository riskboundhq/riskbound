"use client";

import { useActionState } from "react";
import { saveAlertEmail, type AlertEmailState } from "@/app/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MAX_ALERT_ADDRESSES, type AlertEmail } from "@/lib/types";

// Whether alerts are emailed, and to whom. Without `canChange` (a person who
// is not an admin) the setting is shown and cannot be changed.
export function AlertEmailForm({ email, canChange }: { email: AlertEmail; canChange: boolean }) {
  const [state, action, pending] = useActionState<AlertEmailState, FormData>(saveAlertEmail, {});
  const fallback = email.default_address
    ? `Leave empty to use ${email.default_address}, the address your invite was sent to.`
    : "No address is on record for this organisation, so no email is sent until you add one.";
  return (
    // The key resets the fields when the saved setting changes.
    <form key={JSON.stringify(email)} action={action} data-testid="alert-email">
      <div className="space-y-5 rounded-xl border border-border bg-card p-5">
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            name="enabled"
            defaultChecked={email.enabled}
            disabled={!canChange}
            className="mt-1 size-4 accent-foreground"
          />
          <span>
            <span className="block text-sm">Email us when an alert opens</span>
            <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
              Turning this off stops the email only. Alerts still show here and in Slack.
            </span>
          </span>
        </label>
        <label className="grid max-w-xl gap-1.5 text-xs text-muted-foreground">
          Send to
          <Input
            name="addresses"
            type="text"
            inputMode="email"
            autoComplete="off"
            spellCheck={false}
            placeholder={email.default_address ?? "ops@yourcompany.com"}
            defaultValue={email.addresses.join(", ")}
            disabled={!canChange}
          />
          <span className="leading-relaxed">
            Up to {MAX_ALERT_ADDRESSES} addresses, separated by commas. {fallback}
          </span>
        </label>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-4">
        {canChange ? (
          <Button type="submit" disabled={pending}>
            Save email
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">Changing this needs the admin role.</p>
        )}
        {state.error && (
          <p role="alert" className="text-xs text-destructive">
            {state.error}
          </p>
        )}
        {!state.error && state.saved && (
          <p
            role="status"
            data-testid="alert-email-saved"
            className="text-xs text-muted-foreground"
          >
            Saved.
          </p>
        )}
      </div>
    </form>
  );
}
