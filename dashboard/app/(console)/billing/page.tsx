import type { Metadata } from "next";
import { Suspense } from "react";
import { BillingLink } from "@/components/billing";
import { Loading, Notice, PageHeader, SectionTitle, Tile } from "@/components/page-header";
import { api, requireSession } from "@/lib/api";
import { dayWithYear } from "@/lib/format";
import { can } from "@/lib/roles";

export const metadata: Metadata = { title: "Billing" };

// Billing (ADR 0051): what was checked this month, what is included, and
// a way to pay for more. Stripe holds the card and the invoices.
export default function BillingPage({ searchParams }: PageProps<"/billing">) {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Billing"
        description="What was checked this month, what is included, and paying for more."
      />
      <Suspense fallback={<Loading />}>
        <Billing searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

const STATUS = {
  none: "No way to pay added",
  active: "Paying",
  past_due: "A payment failed",
  cancelled: "Cancelled",
} as const;

async function Billing({ searchParams }: { searchParams: PageProps<"/billing">["searchParams"] }) {
  const { role } = await requireSession();
  if (!can(role, "admin")) return <Notice>Billing is for admins.</Notice>;
  const [billing, usage, { paid }] = await Promise.all([api.billing(), api.usage(), searchParams]);
  if (billing === null) {
    return <Notice>This Riskbound server is older than this page. Update it first.</Notice>;
  }
  const included = usage?.included ?? null;
  const used = usage?.checked_actions ?? 0;

  return (
    <>
      {paid === "1" && !billing.paying && (
        <Notice>
          Stripe has your details. This page shows &quot;Paying&quot; once Stripe confirms, usually
          within a minute. Reload to check.
        </Notice>
      )}
      <div className="grid gap-4 md:grid-cols-3" data-testid="billing">
        <Tile label="Checked this month">
          <p className="font-heading tabular text-3xl font-light">{used.toLocaleString("en-US")}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            A checked action is one request for a decision.
          </p>
        </Tile>
        <Tile label="Included">
          <p className="font-heading tabular text-3xl font-light">
            {included === null ? "No limit" : included.toLocaleString("en-US")}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {included === null
              ? "This server sets no monthly allowance."
              : billing.paying
                ? "Checks past this are billed, not refused."
                : "Checks past this are refused until next month."}
          </p>
        </Tile>
        <Tile label="Billing">
          <p className="font-heading text-2xl font-light" data-testid="billing-status">
            {STATUS[billing.status]}
          </p>
          {billing.currentPeriodEnd && billing.status !== "cancelled" && (
            <p className="mt-1 text-xs text-muted-foreground">
              This period ends {dayWithYear(billing.currentPeriodEnd)}
            </p>
          )}
        </Tile>
      </div>

      <section className="grid max-w-2xl gap-4">
        <SectionTitle>Paying for more</SectionTitle>
        {!billing.open ? (
          <Notice>
            Paying for more is not open on this Riskbound yet. Until it is, checks past the
            allowance are refused, and your agents get a clear answer saying so.
          </Notice>
        ) : billing.status === "active" || billing.status === "past_due" ? (
          <>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {billing.status === "active"
                ? "Checks past the allowance are counted and billed by Stripe at the end of each period."
                : "The last payment failed, so this organisation is back on the allowance: checks past it are refused. Update the card with Stripe to go on."}
            </p>
            <BillingLink kind="portal">Manage the card and invoices</BillingLink>
          </>
        ) : (
          <>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Add a way to pay and checks past the allowance are billed instead of refused. You see
              the price on Stripe&apos;s page before you agree to anything.
            </p>
            <BillingLink kind="checkout">Add a way to pay</BillingLink>
            {billing.canManage && <BillingLink kind="portal">See past invoices</BillingLink>}
          </>
        )}
        <p className="text-xs leading-relaxed text-muted-foreground">
          Stripe holds the card and makes the invoices. Riskbound keeps no card details. It tells
          Stripe how many actions were checked, every hour, and nothing about what they were.
        </p>
      </section>
    </>
  );
}
