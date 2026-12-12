"use client";

import { useActionState } from "react";
import type { AlertEmailState } from "@/app/actions/alerts";
import { Problem } from "@/components/problem";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

// Whether an email is sent, and to whom. The form behind the email settings
// of the Alerts and the Approvals pages. Without `canChange` (a person who
// is not an admin) the setting is shown and cannot be changed.
export function EmailSettingForm({
  email,
  canChange,
  save,
  testId,
  label,
  about,
  placeholder,
  most,
  advice,
}: {
  email: { enabled: boolean; addresses: string[]; default_address: string | null };
  canChange: boolean;
  save: (prev: AlertEmailState, form: FormData) => Promise<AlertEmailState>;
  // Names the form for tests. The saved note is `${testId}-saved`.
  testId: string;
  label: string;
  // What turning the email off does and does not stop.
  about: string;
  placeholder: string;
  // The most addresses the backend takes.
  most: number;
  // A last sentence under the addresses field.
  advice?: string;
}) {
  const [state, action, pending] = useActionState<AlertEmailState, FormData>(save, {});
  const fallback = email.default_address
    ? `Leave empty to use ${email.default_address}, the address your invite was sent to.`
    : "No address is on record for this organisation, so no email is sent until you add one.";
  return (
    // The key resets the fields when the saved setting changes.
    <form key={JSON.stringify(email)} action={action} data-testid={testId}>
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
            <span className="block text-sm">{label}</span>
            <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
              {about}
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
            placeholder={email.default_address ?? placeholder}
            defaultValue={email.addresses.join(", ")}
            disabled={!canChange}
          />
          <span className="leading-relaxed">
            Up to {most} addresses, separated by commas. {fallback}
            {advice ? ` ${advice}` : ""}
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
        <Problem text={state.error} small />
        {!state.error && state.saved && (
          <p
            role="status"
            data-testid={`${testId}-saved`}
            className="text-xs text-muted-foreground"
          >
            Saved.
          </p>
        )}
      </div>
    </form>
  );
}
