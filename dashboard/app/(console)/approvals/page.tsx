import type { Metadata } from "next";
import { Suspense } from "react";
import { ApprovalEmailForm } from "@/components/approval-email";
import { ApprovalsList } from "@/components/approvals-list";
import { LiveRefresh } from "@/components/live-refresh";
import { Loading, PageHeader, SectionTitle } from "@/components/page-header";
import { api, requireSession } from "@/lib/api";
import { can } from "@/lib/roles";

export const metadata: Metadata = { title: "Approvals" };

export default function ApprovalsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Approvals"
        description="Actions waiting for a person, oldest first. An approval nobody answers in time is refused."
      >
        <LiveRefresh />
      </PageHeader>
      <Suspense fallback={<Loading />}>
        <List />
      </Suspense>
      <Suspense fallback={null}>
        <Email />
      </Suspense>
    </div>
  );
}

// Who is told by email, where this server can send one. Shown to everyone
// who may read the page; only an admin can change it.
async function Email() {
  const [{ role }, email] = await Promise.all([requireSession(), api.approvalEmail()]);
  if (!email?.available) return null;
  return (
    <section>
      <SectionTitle>Email</SectionTitle>
      <p className="mb-4 max-w-2xl text-sm text-muted-foreground">
        When an action is held, Riskbound emails your team: the agent, the action, the rule that
        asked for a person, the amount if there is one, and when the request runs out. It holds no
        other detail of the action, and nobody can approve from the email. It links here, where the
        person who answers is signed in and named in the record. At most 20 an hour.
      </p>
      <ApprovalEmailForm email={email} canChange={can(role, "admin")} />
    </section>
  );
}

async function List() {
  const [{ role }, { items, fetchedAt }] = await Promise.all([
    requireSession(),
    api.pendingApprovals(),
  ]);
  return <ApprovalsList items={items} now={fetchedAt} canAnswer={can(role, "approve")} />;
}
