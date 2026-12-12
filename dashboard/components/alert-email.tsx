"use client";

import { saveAlertEmail } from "@/app/actions/alerts";
import { EmailSettingForm } from "@/components/email-setting";
import { MAX_ALERT_ADDRESSES, type AlertEmail } from "@/lib/types";

// Whether alerts are emailed, and to whom.
export function AlertEmailForm({ email, canChange }: { email: AlertEmail; canChange: boolean }) {
  return (
    <EmailSettingForm
      email={email}
      canChange={canChange}
      save={saveAlertEmail}
      testId="alert-email"
      label="Email us when an alert opens"
      about="Turning this off stops the email only. Alerts still show here and in Slack."
      placeholder="ops@yourcompany.com"
      most={MAX_ALERT_ADDRESSES}
    />
  );
}
