import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Check, X } from "lucide-react";
import { ClaimForm, EnrolForm, LeaveProgramme, WithdrawClaim } from "@/components/programme";
import { Empty, Loading, Notice, PageHeader, SectionTitle, Tile } from "@/components/page-header";
import { api, requireSession } from "@/lib/api";
import { dayWithYear, money } from "@/lib/format";
import { can } from "@/lib/roles";
import type { ProgrammeCheck } from "@/lib/types";

export const metadata: Metadata = { title: "Cover programme" };

// The cover programme (ADR 0052): who may join, what was agreed, and
// claims read against the record. The provider named in the terms gives
// the cover and decides every claim.
export default function ProgrammePage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Cover programme"
        description="Cover from a named provider for what your agents get wrong, for an organisation that is certified and has a record."
      />
      <Suspense fallback={<Loading />}>
        <Programme />
      </Suspense>
    </div>
  );
}

const CLAIM = {
  submitted: "Waiting for the provider",
  approved: "Approved",
  declined: "Declined",
  paid: "Paid",
  withdrawn: "Withdrawn",
} as const;

function Checks({ checks }: { checks: ProgrammeCheck[] }) {
  return (
    <ul className="grid gap-2">
      {checks.map((c) => (
        <li key={c.key} className="flex items-start gap-3 text-sm" data-ok={c.ok}>
          {c.ok ? (
            <Check className="mt-0.5 size-4 shrink-0 opacity-70" aria-label="Holds" />
          ) : (
            <X className="mt-0.5 size-4 shrink-0 text-destructive" aria-label="Does not hold" />
          )}
          <span className={c.ok ? "text-muted-foreground" : undefined}>{c.detail}</span>
        </li>
      ))}
    </ul>
  );
}

async function Programme() {
  const { role } = await requireSession();
  if (!can(role, "admin")) return <Notice>The cover programme is for admins.</Notice>;
  const programme = await api.programme();
  if (programme === null) {
    return <Notice>This Riskbound server is older than this page. Update it first.</Notice>;
  }
  const { offer, enrolment, eligibility, claims = [] } = programme;
  if (!programme.open && !enrolment) {
    return <Notice>The cover programme is not open on this Riskbound.</Notice>;
  }
  const incidents = enrolment ? ((await api.incidents()) ?? []) : [];
  const claimed = new Set(
    claims
      .filter((c) => c.status !== "withdrawn" && c.status !== "declined")
      .map((c) => c.incidentId),
  );

  return (
    <>
      {enrolment ? (
        <div className="grid gap-4 md:grid-cols-3" data-testid="programme-enrolment">
          <Tile label="Provider">
            <p className="font-heading text-xl font-light">{enrolment.provider}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              <a
                href={enrolment.termsUrl}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4"
              >
                Terms, version {enrolment.termsVersion}
              </a>
              , accepted {dayWithYear(enrolment.acceptedAt)} by {enrolment.acceptedBy}
            </p>
          </Tile>
          <Tile label="Left this year">
            <p className="font-heading tabular text-3xl font-light">
              {money(enrolment.remainingMinor, enrolment.currency)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              of {money(enrolment.capMinor, enrolment.currency)} a year. The year ends{" "}
              {dayWithYear(enrolment.yearEnds)}.
            </p>
          </Tile>
          <Tile label="Approved this year">
            <p className="font-heading tabular text-3xl font-light">
              {money(enrolment.usedMinor, enrolment.currency)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Approved and paid claims. Claims still waiting are not counted.
            </p>
          </Tile>
        </div>
      ) : (
        offer && (
          <section className="grid max-w-2xl gap-4" data-testid="programme-offer">
            <SectionTitle>What is on offer</SectionTitle>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {offer.provider} covers up to {money(offer.capMinor, offer.currency)} a year, on{" "}
              <a
                href={offer.termsUrl}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-4"
              >
                its terms, version {offer.termsVersion}
              </a>
              . What is covered, what is not and what it costs are in those terms, not on this page.
            </p>
            <SectionTitle>Who may join</SectionTitle>
            {eligibility && <Checks checks={eligibility.checks} />}
            {eligibility?.eligible ? (
              <EnrolForm
                version={offer.termsVersion}
                termsUrl={offer.termsUrl}
                provider={offer.provider}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                Once every line holds, a person signed in as themselves can join here.{" "}
                <Link href="/certification" className="underline underline-offset-4">
                  Certification →
                </Link>
              </p>
            )}
          </section>
        )
      )}

      {(enrolment || claims.length > 0) && (
        <section>
          <SectionTitle>Claims</SectionTitle>
          {claims.length === 0 ? (
            <Empty>No claim has been put in.</Empty>
          ) : (
            <ol
              className="grid gap-px overflow-hidden rounded-xl border border-border bg-border"
              data-testid="programme-claims"
            >
              {claims.map((c) => (
                <li key={c.id} className="grid gap-3 bg-card p-4" data-status={c.status}>
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    <span className="tabular">{money(c.amountMinor, c.currency)}</span>
                    <span>{CLAIM[c.status]}</span>
                    {c.decidedMinor !== null && c.status !== "declined" && (
                      <span className="text-muted-foreground">
                        {money(c.decidedMinor, c.currency)} approved
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground">
                      Put in {dayWithYear(c.submittedAt)} by {c.submittedBy}
                    </span>
                    <Link
                      href={`/incidents/${c.incidentId}`}
                      className="text-xs text-muted-foreground underline underline-offset-4"
                    >
                      The incident →
                    </Link>
                    {c.status === "submitted" && <WithdrawClaim id={c.id} />}
                  </div>
                  {c.reason && <p className="text-sm">The provider said: {c.reason}</p>}
                  <Checks checks={c.checks} />
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      {enrolment && (
        <section className="grid gap-4">
          <SectionTitle>Put a claim in</SectionTitle>
          <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
            A claim is about one incident. Open the incident first, add the decisions involved and
            what it cost, then claim here. The record is read against the claim and every line is
            shown to the provider, whether it holds or not.
          </p>
          <ClaimForm
            incidents={incidents
              .filter((i) => !claimed.has(i.id))
              .map((i) => ({ id: i.id, title: i.title }))}
            currency={enrolment.currency}
          />
        </section>
      )}

      <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">{programme.note}</p>

      {enrolment && <LeaveProgramme />}
    </>
  );
}
