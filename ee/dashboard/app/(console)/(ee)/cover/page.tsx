import type { Metadata } from "next";
import { Suspense } from "react";
import { StatusText, type Tone } from "@/components/badges";
import { Empty, Loading, Notice, PageHeader, SectionTitle } from "@/components/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ApiError, api, requireSession } from "@/lib/api";
import { dateTime, dayWithYear, money } from "@/lib/format";
import { can } from "@/lib/roles";
import {
  coverApi,
  type Claim,
  type ClaimStatus,
  type Cover,
  type CoverStatus,
} from "@/lib/ee/cover";
import {
  ClaimActions,
  CoverActions,
  CoverForm,
  OpenClaimForm,
  type ClaimableLoss,
} from "./cover-forms";

// Cover and claims (ADR 0044). Enterprise: commercial licence, see
// ee/LICENSE.

export const metadata: Metadata = { title: "Cover" };

const DESCRIPTION =
  "The terms of a guarantee on one action of one agent, what was guaranteed under them, and claims checked against the signed record.";

export default function CoverPage() {
  return (
    <div className="space-y-8">
      <PageHeader title="Cover" description={DESCRIPTION} />
      <Suspense fallback={<Loading rows={8} />}>
        <Detail />
      </Suspense>
    </div>
  );
}

const COVER_STATUS: Record<CoverStatus, { label: string; tone: Tone }> = {
  draft: { label: "Draft, not in force", tone: "quiet" },
  active: { label: "In force", tone: "normal" },
  ended: { label: "Ended", tone: "quiet" },
};

const CLAIM_STATUS: Record<ClaimStatus, { label: string; tone: Tone }> = {
  open: { label: "Open, not sent", tone: "caution" },
  submitted: { label: "With the provider", tone: "note" },
  accepted: { label: "Accepted, not paid", tone: "caution" },
  declined: { label: "Declined", tone: "stop" },
  paid: { label: "Paid", tone: "normal" },
  withdrawn: { label: "Withdrawn", tone: "quiet" },
};

async function Detail() {
  const { role } = await requireSession();
  if (!can(role, "admin")) return <Notice>Cover and claims are for admins.</Notice>;

  let covers: Cover[];
  let disclaimer: string;
  let claims: Claim[];
  try {
    const [list, claimList] = await Promise.all([coverApi.covers(), coverApi.claims()]);
    ({ covers, disclaimer } = list);
    claims = claimList;
  } catch (err) {
    // A Community backend answers 402: this dashboard has the page, the
    // server does not have the feature.
    if (err instanceof ApiError && err.status === 402) {
      return (
        <Empty>
          Cover and claims are part of Riskbound Enterprise. This Riskbound server runs the
          Community edition.
        </Empty>
      );
    }
    throw err;
  }
  const [agents, losses] = await Promise.all([api.agents().catch(() => []), api.losses()]);

  // A loss can be claimed for when it is tied to a decision and has no
  // claim that is still alive.
  const taken = new Set(
    claims.filter((c) => c.status !== "withdrawn" && c.status !== "declined").map((c) => c.lossId),
  );
  const claimable: ClaimableLoss[] = (losses ?? [])
    .filter((l) => l.decisionId && !taken.has(l.id))
    .map((l) => ({
      id: l.id,
      label: `${dayWithYear(l.occurredAt)} · ${l.agent}${l.tool ? ` · ${l.tool}` : ""} · ${money(l.netMinor, l.currency)} after what came back`,
    }));

  return (
    <>
      <section
        role="note"
        className="rounded-md border border-amber-500/40 bg-amber-500/5 p-4 text-sm"
      >
        <p className="font-medium">Terms a person wrote down. Not a guarantee from Riskbound.</p>
        <p className="mt-1 text-muted-foreground">{disclaimer}</p>
      </section>

      <section>
        <SectionTitle>Covers</SectionTitle>
        {covers.length > 0 ? <CoversTable covers={covers} /> : <Empty>No cover yet.</Empty>}
      </section>

      <section>
        <SectionTitle>Write down a cover</SectionTitle>
        <CoverForm agents={agents.map((a) => a.key)} />
        <p className="mt-3 max-w-2xl text-xs leading-relaxed text-muted-foreground">
          Write the terms as the provider agreed them. A cover is for one agent, one tool and one
          currency, and only one can be in force for those at a time. The fee is worked out from the
          actions Riskbound cleared and that ran. It is a figure for you and the provider, not a
          bill from Riskbound.
        </p>
      </section>

      <section>
        <SectionTitle>Claims</SectionTitle>
        {claims.length > 0 ? <ClaimsTable claims={claims} /> : <Empty>No claim yet.</Empty>}
      </section>

      <section>
        <SectionTitle>Open a claim</SectionTitle>
        {claimable.length > 0 ? (
          <OpenClaimForm losses={claimable} />
        ) : (
          <Empty>
            No loss can be claimed for. Record the loss on the Losses page first, against the
            decision it came from.
          </Empty>
        )}
        <p className="mt-3 max-w-2xl text-xs leading-relaxed text-muted-foreground">
          A claim needs a loss that is tied to a decision, made while a cover was in force for that
          agent and tool. Riskbound then asks the signed record whether the action was cleared to
          run, whether the loss is inside the terms and whether the record is intact. It does not
          check that the loss is real, and the answer to the claim is the provider&apos;s.
        </p>
      </section>
    </>
  );
}

function CoversTable({ covers }: { covers: Cover[] }) {
  return (
    <Table data-testid="covers">
      <TableHeader>
        <TableRow>
          <TableHead>Cover</TableHead>
          <TableHead>For</TableHead>
          <TableHead>Terms</TableHead>
          <TableHead>In force</TableHead>
          <TableHead className="text-right">Term limit left</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {covers.map((c) => (
          <TableRow key={c.id}>
            <TableCell className="text-sm whitespace-normal">
              {c.name}
              <div className="text-xs text-muted-foreground">
                {c.provider}
                {c.providerReference ? `, ${c.providerReference}` : ""}
              </div>
            </TableCell>
            <TableCell className="font-mono text-sm">
              {c.agent}
              <div className="text-xs text-muted-foreground">
                {c.tool}, {c.currency}
              </div>
            </TableCell>
            <TableCell className="text-sm whitespace-normal">
              Up to {money(c.perActionLimitMinor, c.currency)} an action
              <div className="max-w-64 text-xs text-muted-foreground">
                {money(c.termLimitMinor, c.currency)} over the term, excess{" "}
                {money(c.excessMinor, c.currency)}, fee {(c.feeBps / 100).toFixed(2)}% of the value
                guaranteed
                {c.requiresProvenAgent ? ", proven agents only" : ""}
                {c.requiresGateway ? ", gateway only" : ""}
              </div>
            </TableCell>
            <TableCell className="text-sm">
              <StatusText tone={COVER_STATUS[c.status].tone}>
                {COVER_STATUS[c.status].label}
              </StatusText>
              <div className="text-xs text-muted-foreground">
                {c.inForce
                  ? `${dayWithYear(c.inForce.from)} to ${dayWithYear(c.inForce.to)}`
                  : `Written for ${dayWithYear(c.startsAt)} to ${dayWithYear(c.endsAt)}`}
              </div>
            </TableCell>
            <TableCell className="text-right text-sm">
              {c.status === "draft" ? "" : money(c.leftMinor, c.currency)}
              <div className="mt-2">
                <CoverActions cover={c} />
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ClaimsTable({ claims }: { claims: Claim[] }) {
  return (
    <Table data-testid="claims">
      <TableHeader>
        <TableRow>
          <TableHead>Opened</TableHead>
          <TableHead>Cover</TableHead>
          <TableHead>What the record says</TableHead>
          <TableHead className="text-right">Claimed, agreed and paid</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {claims.map((c) => {
          const failed = c.checks.filter((k) => !k.passed);
          return (
            <TableRow key={c.id}>
              <TableCell className="text-sm">
                {dateTime(c.openedAt)}
                <div className="text-xs text-muted-foreground">{c.openedBy}</div>
              </TableCell>
              <TableCell className="text-sm whitespace-normal">
                {c.coverName}
                <div className="font-mono text-xs text-muted-foreground">
                  {c.agent}, {c.tool}
                </div>
                {c.providerReference && (
                  <div className="text-xs text-muted-foreground">{c.providerReference}</div>
                )}
              </TableCell>
              <TableCell className="text-sm whitespace-normal">
                <StatusText tone={CLAIM_STATUS[c.status].tone}>
                  {CLAIM_STATUS[c.status].label}
                </StatusText>
                <div className="max-w-72 text-xs text-muted-foreground">
                  {c.supported
                    ? `The record supports it: all ${c.checks.length} checks pass.`
                    : `The record does not support it. ${failed.map((k) => k.detail).join(". ")}.`}
                </div>
                {c.note && <div className="max-w-72 text-xs text-muted-foreground">{c.note}</div>}
              </TableCell>
              <TableCell className="text-right text-sm">
                {money(c.claimedMinor, c.currency)}
                <div className="text-xs text-muted-foreground">
                  {c.agreedMinor === null
                    ? "No answer yet"
                    : `${money(c.agreedMinor, c.currency)} agreed`}
                  {c.paidMinor === null ? "" : `, ${money(c.paidMinor, c.currency)} paid`}
                </div>
                <div className="mt-2">
                  <ClaimActions claim={c} />
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
