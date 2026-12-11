import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CopyButton } from "@/components/copy-button";
import { Empty, Loading, Notice, PageHeader, SectionTitle } from "@/components/page-header";
import { AdmissionBox, AdmitOrgForm, AdmittedOrgs, PassportsSeen } from "@/components/passports";
import {
  CheckRequirements,
  PublishRequirements,
  RequirementsForm,
} from "@/components/requirements";
import { ApiError, api, requireSession } from "@/lib/api";
import { requiredUrl } from "@/lib/env";
import { dateTime } from "@/lib/format";
import { can, roleWithArticle } from "@/lib/roles";
import type { PassportStatement } from "@/lib/types";

export const metadata: Metadata = { title: "Passports" };

// Passports (ADR 0041). Two sides on one page: what your own agents'
// passports say to others, and whose agents you admit on one.
export default function PassportsPage({ searchParams }: PageProps<"/passports">) {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Passports"
        description="A passport is a short signed statement from Riskbound about an agent: who runs it, which policy is live, what its last attack test found and what it asked for lately. Another organisation on this Riskbound can ask for one before it lets the agent use its tools."
      />
      <Suspense fallback={<Loading />}>
        <Passports searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Passports({
  searchParams,
}: {
  searchParams: PageProps<"/passports">["searchParams"];
}) {
  const { role } = await requireSession();
  if (!can(role, "admin")) {
    return <Notice>Passports are for admins. You are signed in as {roleWithArticle(role)}.</Notice>;
  }
  const [org, admission, agents, requirements, params] = await Promise.all([
    api.passportOrg(),
    api.passportAdmission(),
    api.agents().catch(() => []),
    // Null on a backend from before requirements (ADR 0045).
    api.requirements(),
    searchParams,
  ]);
  if (!org || !admission) {
    return <Notice>This Riskbound server is older than passports. Update it first.</Notice>;
  }
  if (!org.available) {
    return (
      <Notice>
        This server signs nothing, so it cannot make or check a passport. Give it an evidence
        signing key first.
      </Notice>
    );
  }
  const names = agents.map((a) => a.key);
  const asked = typeof params.agent === "string" ? params.agent : undefined;
  const chosen = asked && names.includes(asked) ? asked : names[0];

  return (
    <>
      <section>
        <SectionTitle>Your organisation</SectionTitle>
        <div className="grid gap-3 rounded-xl border border-border bg-card p-5">
          <div className="flex flex-wrap items-center gap-2">
            <code
              data-testid="org-id"
              className="rounded bg-muted px-2 py-1.5 font-mono text-sm select-all"
            >
              {org.org.id}
            </code>
            <CopyButton value={org.org.id} />
          </div>
          <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
            Give this id to an organisation that should admit your agents. It is not a secret: it
            lets nobody in anywhere, and it says nothing else about you. Your passports carry it
            with the name {org.org.name}.
          </p>
        </div>
      </section>

      <section>
        <SectionTitle>What a passport says about your agent</SectionTitle>
        {chosen ? (
          <>
            {names.length > 1 && (
              <p className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {names.map((n) => (
                  <Link
                    key={n}
                    href={`/passports?agent=${encodeURIComponent(n)}`}
                    aria-current={n === chosen ? "true" : undefined}
                    className={
                      n === chosen
                        ? "font-mono text-foreground"
                        : "font-mono text-muted-foreground hover:text-foreground"
                    }
                  >
                    {n}
                  </Link>
                ))}
              </p>
            )}
            <Suspense fallback={<Loading />}>
              <Preview agent={chosen} />
            </Suspense>
          </>
        ) : (
          <Empty>Register an agent first. A passport is for one agent.</Empty>
        )}
      </section>

      <section>
        <SectionTitle>Outside agents you admit</SectionTitle>
        <div className="grid gap-6">
          <AdmissionBox admission={admission} />
          <AdmitOrgForm />
          {admission.orgs.length > 0 && <AdmittedOrgs admission={admission} />}
        </div>
      </section>

      {requirements && (
        <section>
          <SectionTitle>What you require of an outside agent</SectionTitle>
          <div className="grid gap-6">
            {/* Keyed by the last save, so the fields show what was saved. */}
            <RequirementsForm key={requirements.updatedAt ?? "new"} requirements={requirements} />
            {requirements.asks.length > 0 && (
              <PublishRequirements
                requirements={requirements}
                link={requirements.published ? requiredUrl(requirements.published.id) : null}
              />
            )}
          </div>
        </section>
      )}

      {requirements && names.length > 0 && (
        <section>
          <SectionTitle>Check your agent against someone&apos;s requirements</SectionTitle>
          <CheckRequirements agents={names} />
        </section>
      )}

      <section>
        <SectionTitle>Passports shown to you</SectionTitle>
        {admission.seen.length > 0 ? (
          <PassportsSeen admission={admission} />
        ) : (
          <Empty>
            None yet. A passport is shown when another organisation&apos;s agent connects to your
            gateway with one.
          </Empty>
        )}
      </section>
    </>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 border-b border-border py-3 last:border-b-0 md:grid-cols-[14rem_1fr]">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

const yes = (on: boolean) => (on ? "On" : "Off");

async function Preview({ agent }: { agent: string }) {
  let p: PassportStatement;
  try {
    p = await api.passportPreview(agent);
  } catch (err) {
    return (
      <Notice>
        {err instanceof ApiError
          ? `${err.message}.`
          : "Riskbound could not be reached. Try again in a moment."}
      </Notice>
    );
  }
  const test = p.attackTest;
  return (
    <div data-testid="passport-preview">
      <dl className="rounded-xl border border-border bg-card px-5">
        <Fact label="Organisation">
          {p.org.name} <span className="font-mono text-xs text-muted-foreground">{p.org.id}</span>
        </Fact>
        <Fact label="Agent">
          <span className="font-mono">{p.agent.name}</span>, registered{" "}
          {dateTime(p.agent.registeredAt)}
        </Fact>
        <Fact label="Policy">
          {p.policy
            ? `Version ${p.policy.version}${p.policy.liveSince ? `, live since ${dateTime(p.policy.liveSince)}` : ""}`
            : "No policy is live"}
        </Fact>
        <Fact label="Attack test">
          {test
            ? `${test.holds ? "Held" : "Did not hold"} on ${dateTime(test.ranAt)}: ${test.passed} passed, ${test.failed} failed, ${test.notRun} not run. ${
                test.current
                  ? "The live policy is the one that was tested."
                  : "The policy has changed since. Run it again."
              }`
            : "Never run"}
        </Fact>
        <Fact label={`Last ${p.record.days} days`}>
          {p.record.decisions} actions checked: {p.record.allowed} allowed, {p.record.held} sent to
          a person, {p.record.blocked} blocked
        </Fact>
        <Fact label="Agent keys bound to agents only">{yes(p.controls.boundKeysOnly)}</Fact>
        <Fact label="Approved tools only">{yes(p.controls.approvedToolsOnly)}</Fact>
        <Fact label="People sign in as themselves">{yes(p.controls.peopleOnly)}</Fact>
      </dl>
      <p className="mt-3 max-w-2xl text-xs leading-relaxed text-muted-foreground">
        These are facts this server holds now. A passport also says where it may be shown, lasts
        minutes, and says whether it was asked for with a key that acts for this agent only. It is
        not a certification, and it promises nothing about what the agent will do next.
      </p>
    </div>
  );
}
