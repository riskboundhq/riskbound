import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AttackBadge } from "@/components/attack-test";
import { IssueCertificate, ListCertificate, WithdrawCertificate } from "@/components/certification";
import { Loading, Notice, PageHeader, SectionTitle } from "@/components/page-header";
import { api, requireSession } from "@/lib/api";
import { certifiedBadgeUrl, certifiedUrl } from "@/lib/env";
import { dateTime } from "@/lib/format";
import { can } from "@/lib/roles";

export const metadata: Metadata = { title: "Certification" };

// Riskbound Certified (ADR 0049): where the organisation stands against
// the published standard, and its certificate. The standard is Riskbound's
// own, checked by Riskbound from how the organisation has set it up. It is
// not an audit by anyone outside.
export default function CertificationPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Certification"
        description="Riskbound Certified: a published standard for organisations that run AI agents, checked again each time your certificate is looked at."
      />
      <Suspense fallback={<Loading />}>
        <Certification />
      </Suspense>
    </div>
  );
}

// Where to go to make each criterion hold.
const FIX: Record<string, { href: string; label: string }> = {
  live_policy: { href: "/policies", label: "Policies" },
  attack_test_holds: { href: "/attack-test", label: "Attack test" },
  attack_test_current: { href: "/attack-test", label: "Run it again" },
  attack_test_recent: { href: "/attack-test", label: "Run it again" },
  bound_keys_only: { href: "/keys", label: "Keys" },
  approved_tools_only: { href: "/agents", label: "Agents" },
  people_only: { href: "/people", label: "People" },
  in_use: { href: "/decisions", label: "Decisions" },
};

async function Certification() {
  const session = await requireSession();
  if (!can(session.role, "admin")) {
    return <Notice>Certification is for admins.</Notice>;
  }
  const status = await api.certification();
  if (!status) {
    return <Notice>This Riskbound server is older than this page. Update it first.</Notice>;
  }
  const cert = status.certificate;
  const page = cert ? certifiedUrl(cert.id) : null;
  const badge = cert ? certifiedBadgeUrl(cert.id) : null;
  const unmet = status.results.filter((r) => !r.met).length;
  // The organisation's own name is the tenant's, which the header shows. A
  // person fills in what they want on the certificate.
  const person = session.kind !== "key";

  return (
    <>
      {cert && (
        <section
          className="grid gap-4 rounded-xl border border-border bg-card p-5"
          data-testid="certificate"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 className="text-lg font-normal">
              {cert.status === "certified" ? "Riskbound Certified" : "Your certificate has lapsed"}
            </h2>
            <p className="font-mono text-xs text-muted-foreground">{cert.standard}</p>
          </div>
          <p className="text-sm">
            {cert.name} <span className="text-muted-foreground">· {cert.domain}</span>
          </p>
          <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
            Issued {dateTime(cert.issuedAt)} by {cert.issuedBy}. Last checked{" "}
            {dateTime(cert.checkedAt)}.{" "}
            {cert.status === "lapsed"
              ? "A criterion below stopped holding, so the public page and the badge say lapsed. They say certified again as soon as every criterion holds."
              : "It stays certified while every criterion below holds."}
          </p>
          {page && (
            <p className="text-sm">
              Public page:{" "}
              <a href={page} className="break-all underline underline-offset-4">
                {page}
              </a>
            </p>
          )}
          {page && badge && cert.status === "certified" && (
            <AttackBadge
              reportUrl={page}
              badgeUrl={badge}
              alt="Riskbound Certified"
              about="It links to your certificate and is drawn from it each time it is shown. If the certificate lapses or is withdrawn, the badge turns grey and says so. It says certified against Riskbound's own published standard, which is what this is: not an audit by anyone outside."
            />
          )}
          <ListCertificate listed={cert.listed} lapsed={cert.status === "lapsed"} />
          <WithdrawCertificate />
        </section>
      )}

      <section>
        <SectionTitle>The standard, {status.standard}</SectionTitle>
        <p className="mb-4 max-w-3xl text-sm text-muted-foreground">
          {unmet === 0
            ? "Every criterion holds."
            : `${unmet} of ${status.results.length} criteria ${unmet === 1 ? "does" : "do"} not hold yet.`}{" "}
          Riskbound reads each one from how your organisation is set up. Nobody outside audits it,
          and it says nothing about any law.
        </p>
        <ol
          className="grid gap-px overflow-hidden rounded-xl border border-border bg-border"
          data-testid="criteria"
        >
          {status.results.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-start justify-between gap-4 bg-card p-4"
              data-criterion={r.id}
              data-met={r.met}
            >
              <div className="max-w-2xl">
                <p className="text-sm">{r.asks}</p>
                <p className="mt-1 text-xs text-muted-foreground">{r.found}</p>
              </div>
              <div className="flex items-center gap-4">
                {!r.met && FIX[r.id] && (
                  <Link href={FIX[r.id]!.href} className="text-sm underline underline-offset-4">
                    {FIX[r.id]!.label} →
                  </Link>
                )}
                <span
                  className={
                    r.met
                      ? "font-mono text-xs text-muted-foreground"
                      : "rounded-full bg-primary px-2 py-0.5 font-mono text-[11px] text-primary-foreground"
                  }
                >
                  {r.met ? "holds" : "to do"}
                </span>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {!cert && (
        <section>
          <SectionTitle>Ask for the certificate</SectionTitle>
          {!status.canSign ? (
            <Notice>
              This server has no signing key, so it issues no certificate: nobody could check one.
            </Notice>
          ) : !status.met ? (
            <Notice>The certificate can be issued once every criterion above holds.</Notice>
          ) : !person ? (
            <Notice>
              Sign in as yourself to ask for it. The certificate names the domain of your email
              address, and an admin key has none.
            </Notice>
          ) : (
            <IssueCertificate suggested="" />
          )}
        </section>
      )}
    </>
  );
}
