import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PolicyEditor } from "@/components/policy-editor";
import { Loading, PageHeader } from "@/components/page-header";
import { api } from "@/lib/api";
import { STARTER_POLICY } from "@/lib/policy-template";

export const metadata: Metadata = { title: "New policy version" };

export default function NewPolicyPage({ searchParams }: PageProps<"/policies/new">) {
  return (
    <div className="space-y-6">
      <PageHeader
        title="New policy version"
        description="Edit the rules, try requests against them, then save. Nothing changes until you make the new version live."
      >
        <Link href="/policies" className="text-sm text-muted-foreground hover:text-foreground">
          ← All versions
        </Link>
      </PageHeader>
      <Suspense fallback={<Loading rows={6} />}>
        <Editor searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Editor({
  searchParams,
}: {
  searchParams: PageProps<"/policies/new">["searchParams"];
}) {
  const { from } = await searchParams;
  const fromVersion = typeof from === "string" ? Number(from) : NaN;

  const [start, agents] = await Promise.all([
    Number.isSafeInteger(fromVersion) ? api.policy(fromVersion) : api.livePolicy(),
    api.agents(),
  ]);

  return (
    <PolicyEditor
      initialSource={start?.source ?? STARTER_POLICY}
      startedFrom={start ? `based on v${start.version}` : "starter example"}
      agents={agents.filter((a) => a.status !== "killed").map((a) => a.key)}
    />
  );
}
