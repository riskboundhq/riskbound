import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PolicyEditor } from "@/components/policy-editor";
import { Loading, PageHeader } from "@/components/page-header";
import { api, requireSession } from "@/lib/api";
import { can } from "@/lib/roles";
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
  const { from, learned, tool, kind } = await searchParams;
  const fromVersion = typeof from === "string" ? Number(from) : NaN;

  const [{ role }, start, agents, suggestion] = await Promise.all([
    requireSession(),
    Number.isSafeInteger(fromVersion) ? api.policy(fromVersion) : api.livePolicy(),
    api.agents(),
    typeof learned === "string" ? findSuggestion(learned, tool, kind) : null,
  ]);
  const base = start?.source ?? STARTER_POLICY;

  return (
    <PolicyEditor
      initialSource={suggestion ? `${base.trimEnd()}\n\n${suggestion.cedar}\n` : base}
      startedFrom={
        (start ? `based on v${start.version}` : "starter example") +
        (suggestion ? ", with a suggestion from the behaviour model" : "")
      }
      agents={agents.filter((a) => a.status !== "killed").map((a) => a.key)}
      canSave={can(role, "admin")}
    />
  );
}

// A suggestion is looked up by agent, tool and kind and its text comes from
// the API, so a link can never put arbitrary text into a draft.
async function findSuggestion(agent: string, tool: unknown, kind: unknown) {
  const overview = await api.behaviour(agent);
  return overview.suggestions.find((s) => s.tool === tool && s.kind === kind) ?? null;
}
