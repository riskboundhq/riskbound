import type { Metadata } from "next";
import { Suspense } from "react";
import { ApprovalsList } from "@/components/approvals-list";
import { LiveRefresh } from "@/components/live-refresh";
import { Loading, PageHeader } from "@/components/page-header";
import { api } from "@/lib/api";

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
  const { items, fetchedAt } = await api.pendingApprovals();
  return <ApprovalsList items={items} now={fetchedAt} />;
}
