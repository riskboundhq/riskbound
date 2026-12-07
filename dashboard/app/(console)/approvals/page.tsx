import type { Metadata } from "next";
import { Suspense } from "react";
import { ApprovalsList } from "@/components/approvals-list";
import { LiveRefresh } from "@/components/live-refresh";
import { Loading, PageHeader } from "@/components/page-header";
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
    </div>
  );
}

async function List() {
  const [{ role }, { items, fetchedAt }] = await Promise.all([
    requireSession(),
    api.pendingApprovals(),
  ]);
  return <ApprovalsList items={items} now={fetchedAt} canAnswer={can(role, "approve")} />;
}
