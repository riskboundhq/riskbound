import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { MakeLive } from "@/components/make-live";
import { PolicyReplay } from "@/components/policy-replay";
import { Loading, PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { ApiError, api, requireSession } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { can } from "@/lib/roles";

export const metadata: Metadata = { title: "Policy version" };

export default function PolicyVersionPage({ params }: PageProps<"/policies/[version]">) {
  return (
    <div className="space-y-6">
      <Suspense fallback={<Loading rows={6} />}>
        <Detail params={params} />
      </Suspense>
    </div>
  );
}

async function Detail({ params }: { params: PageProps<"/policies/[version]">["params"] }) {
  const version = Number((await params).version);
  if (!Number.isSafeInteger(version)) notFound();

  let policy;
  try {
    policy = await api.policy(version);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
  // Making a version live is for admins. Nobody else is shown the control.
  const admin = can((await requireSession()).role, "admin");
  const live = policy.active || !admin ? null : await api.livePolicy();
  const agents = policy.active ? [] : await api.agents();

  return (
    <>
      <PageHeader title={`Policy v${policy.version}`} description={policy.note ?? "No note."}>
        <Link href="/policies" className="text-sm text-muted-foreground hover:text-foreground">
          ← All versions
        </Link>
      </PageHeader>

      <dl className="grid gap-4 text-sm sm:grid-cols-4">
        <Fact label="State">
          {policy.active ? <span className="text-emerald-300">Live</span> : "Stored, not live"}
        </Fact>
        <Fact label="Fingerprint">
          <span className="font-mono text-xs">{policy.sourceHash.slice(0, 16)}</span>
        </Fact>
        <Fact label="Created">{dateTime(policy.createdAt)}</Fact>
        <Fact label="Went live">{policy.activatedAt ? dateTime(policy.activatedAt) : "Never"}</Fact>
      </dl>

      <div className="flex flex-wrap items-start gap-3">
        {admin && !policy.active && (
          <MakeLive version={policy.version} liveVersion={live?.version ?? null} />
        )}
        <Link
          href={`/policies/new?from=${policy.version}`}
          className={buttonVariants({ variant: "outline" })}
        >
          {admin ? "Start a new version from this" : "Try requests against this"}
        </Link>
      </div>

      {/* Before a stored version goes live: what it would have changed. */}
      {!policy.active && (
        <PolicyReplay version={policy.version} agents={agents.map((a) => a.key)} />
      )}

      {/* The text goes in <code>: browsers drop a newline that directly follows
          <pre>, which would make the page differ from what the server sent. */}
      <pre className="overflow-x-auto rounded-xl border border-border bg-card p-4 font-mono text-[13px] leading-6">
        <code>{policy.source}</code>
      </pre>
    </>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-1">{children}</dd>
    </div>
  );
}
