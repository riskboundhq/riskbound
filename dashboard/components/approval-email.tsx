"use client";

import { saveApprovalEmail } from "@/app/actions/alerts";
import { EmailSettingForm } from "@/components/email-setting";
import { MAX_APPROVAL_ADDRESSES, type ApprovalEmail } from "@/lib/types";

// Whether a held action is emailed, and to whom.
export function ApprovalEmailForm({
  email,
  canChange,
}: {
  email: ApprovalEmail;
  canChange: boolean;
}) {
  return (
    <EmailSettingForm
      email={email}
      canChange={canChange}
      save={saveApprovalEmail}
      testId="approval-email"
      label="Email us when an action is waiting"
      about="Turning this off stops the email only. The action still waits here, and in Slack where that is set up."
      placeholder="approvers@yourcompany.com"
      most={MAX_APPROVAL_ADDRESSES}
      advice="A shared mailbox that the people who approve all read works well."
    />
  );
}
