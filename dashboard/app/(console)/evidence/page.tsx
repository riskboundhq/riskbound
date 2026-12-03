import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { cn } from "cn";
import { Loading, PageHeader, SectionTitle, Tile } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api } from "@/lib/api";
import { dateTime } from "@/lib/format";
import type { SigningKeyUse, VerifyReport } from "@/lib/types";

export const metadata: Metadata = { title: "Evidence" };

// What each problem means, in words.
const PROBLEMS: Record<string, string> = {
  chain: "The chain does not add up: an event was edited, removed or reordered.",
  bad_signature: "A signature does not match its event.",
  unknown_key: "An event is signed by a key this server does not know.",
  unsigned_after_signed: "An unsigned event follows a signed one: a signature was stripped.",
  key_outside_window: "An event is signed by a key outside the time that key was in use.",
  time_out_of_order: "An event is dated well before an earlier one: it was backdated.",
  sealed_events_missing: "Events that a seal holds are missing from the database.",
  sealed_event_changed: "An event that was sealed is different now.",
  seal_gap: "The seal records do not follow on from each other.",
  seal_record_missing: "The store has a seal object with no record here.",
  seal_object_missing: "A seal record names an object the store does not have.",
  seal_object_mismatch: "A seal object does not match its record.",
  seal_store_unavailable: "The seal store could not be read, so seals were not checked.",
};

export default function EvidencePage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Evidence"
        description="Every decision is recorded in a hash chain, and each event is signed. This page checks all of it now."
      >
        <div className="flex gap-2">
          <Link href="/evidence" className={buttonVariants({ variant: "outline" })}>
            Check again
          </Link>
          {/* A plain link: the download is a file, not a page. */}
          <a href="/evidence/export" download className={buttonVariants()}>
            Download export
          </a>
        </div>
      </PageHeader>
      <Suspense fallback={<Loading rows={8} />}>
        <Report />
      </Suspense>
    </div>
  );
}

async function Report() {
  const [{ report, checkedAt }, keys] = await Promise.all([
    api.verifyEvidence(),
    api.signingKeys(),
  ]);
  const s = report.signatures;

  return (
    <>
      <Verdict report={report} checkedAt={checkedAt} />

      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Check
          label="Chain"
          ok={report.chain.ok}
          value={report.chain.ok ? "Intact" : `Broken at event ${report.chain.brokenAtSeq}`}
        >
          Each event holds the hash of the one before it, from event 1 to event {report.checked}.
        </Check>
        <Check
          label="Signatures"
          ok={s.invalid === 0 && report.problem !== "unsigned_after_signed"}
          value={`${s.signed} signed · ${s.invalid} invalid`}
        >
          {s.unsigned === 0
            ? "Every event is signed."
            : s.legacyUnsignedThroughSeq !== null
              ? `${s.unsigned} unsigned, written before signing was turned on (up to event ${s.legacyUnsignedThroughSeq}).`
              : `${s.unsigned} unsigned.`}
        </Check>
        <Check
          label="Key windows"
          ok={s.outsideKeyWindow === 0}
          value={s.outsideKeyWindow === 0 ? "All inside" : `${s.outsideKeyWindow} outside`}
        >
          Each key verifies only events dated while it was in use, give or take{" "}
          {Math.round(keys.keyWindowGraceSeconds / 60)} minutes.
        </Check>
        <Check
          label="Seals"
          ok={report.seals.findings.length === 0}
          value={
            !report.seals.enabled
              ? "Off"
              : report.seals.count === 0
                ? "None yet"
                : `${report.seals.count} seal${report.seals.count === 1 ? "" : "s"}`
          }
          muted={!report.seals.enabled}
        >
          {report.seals.enabled
            ? report.seals.sealedThroughSeq === null
              ? "Nothing sealed yet."
              : `Sealed through event ${report.seals.sealedThroughSeq}.`
            : "Sealing is off. Copying evidence to a write-once store is part of Riskbound Enterprise."}
        </Check>
      </section>

      <Seals report={report} />

      <section>
        <SectionTitle>Signing keys</SectionTitle>
        <p className="mb-3 text-sm text-muted-foreground">
          The public keys that signed this workspace&apos;s events. A retired key still verifies the
          events of its period. Private keys never leave the server.
        </p>
        <Keys keys={keys.keys} />
        {keys.unsignedEvents > 0 && (
          <p className="mt-2 text-xs text-muted-foreground">
            {keys.unsignedEvents} event{keys.unsignedEvents === 1 ? " is" : "s are"} unsigned.
          </p>
        )}
      </section>

      <section>
        <SectionTitle>Check it without us</SectionTitle>
        <p className="text-sm text-muted-foreground">
          Download the export, save each public key above as a <code>.pem</code> file, and run the
          standalone checker from the platform repository. It needs only Node.
        </p>
        <pre className="mt-3 overflow-x-auto rounded-xl border border-border bg-card p-3 font-mono text-[12px]">
          <code>node scripts/verify-evidence.ts --public-key key.pem riskbound-evidence.jsonl</code>
        </pre>
      </section>
    </>
  );
}

function Verdict({ report, checkedAt }: { report: VerifyReport; checkedAt: number }) {
  return (
    <section
      className={cn(
        "rounded-md border p-5",
        report.ok ? "border-emerald-500/30 bg-emerald-500/5" : "border-primary/50 bg-primary/10",
      )}
    >
      <p className="text-lg">
        {report.ok
          ? `The record holds. ${report.checked} events checked.`
          : `Problem at event ${report.brokenAtSeq ?? "?"}.`}
      </p>
      {!report.ok && report.problem && (
        <p className="mt-1 text-sm">
          {PROBLEMS[report.problem] ?? report.problem}{" "}
          <span className="font-mono text-xs text-muted-foreground">({report.problem})</span>
        </p>
      )}
      {report.ok && !report.fullySigned && (
        <p className="mt-1 text-sm text-muted-foreground">
          Some events are from before signing and are unsigned.
        </p>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        Checked {dateTime(new Date(checkedAt).toISOString())}.
      </p>
    </section>
  );
}

function Check({
  label,
  value,
  ok,
  muted = false,
  children,
}: {
  label: string;
  value: string;
  ok: boolean;
  muted?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Tile label={label}>
      <p
        className={cn(
          "text-base",
          muted ? "text-muted-foreground" : ok ? "text-emerald-300" : "text-destructive",
        )}
      >
        {value}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">{children}</p>
    </Tile>
  );
}

function Seals({ report }: { report: VerifyReport }) {
  const seals = report.seals;
  if (!seals.enabled) return null;
  return (
    <section>
      <SectionTitle>Sealing</SectionTitle>
      <dl className="grid gap-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">Waiting for the next seal</dt>
          <dd className="mt-1">
            {seals.unsealed
              ? `${seals.unsealed.count} events (${seals.unsealed.fromSeq} to ${seals.unsealed.toSeq})`
              : "None"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Store</dt>
          <dd className="mt-1">
            {seals.store.error
              ? `Could not be read: ${seals.store.error}`
              : seals.store.checked
                ? `${seals.store.objects} objects checked`
                : "Not checked"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Last seal run</dt>
          <dd className="mt-1">
            {seals.status?.lastError
              ? `Failing (${seals.status.failures} in a row): ${seals.status.lastError}`
              : seals.status?.lastSuccessAt
                ? `Worked ${dateTime(seals.status.lastSuccessAt)}`
                : "Not run yet"}
          </dd>
        </div>
      </dl>
      {seals.findings.length > 0 && (
        <ul className="mt-4 space-y-2 text-sm">
          {seals.findings.map((f, i) => (
            <li key={i} className="rounded-md border border-primary/40 p-3">
              <span className="font-mono text-xs">{f.problem}</span>
              {f.seq !== null && <span className="text-muted-foreground"> at event {f.seq}</span>}
              <p className="mt-1 text-muted-foreground">{f.detail}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Keys({ keys }: { keys: SigningKeyUse[] }) {
  if (keys.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
        No signed events yet. This server may be running with signing off.
      </p>
    );
  }
  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Key</TableHead>
            <TableHead>State</TableHead>
            <TableHead>In use</TableHead>
            <TableHead>Events signed</TableHead>
            <TableHead>Public key</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {keys.map((k) => (
            <TableRow key={k.keyId}>
              <TableCell>
                <div className="font-mono text-xs">{k.keyId}</div>
                <div className="text-xs text-muted-foreground">{k.algorithm ?? "unknown"}</div>
              </TableCell>
              <TableCell className="text-xs">
                {!k.known ? (
                  <span className="text-destructive">Not known to this server</span>
                ) : k.current ? (
                  <span className="text-emerald-300">Current</span>
                ) : (
                  "Retired"
                )}
              </TableCell>
              <TableCell className="text-xs whitespace-nowrap text-muted-foreground">
                {k.firstUsedAt ? dateTime(k.firstUsedAt) : "?"} to{" "}
                {k.retiredAt ? dateTime(k.retiredAt) : "now"}
              </TableCell>
              <TableCell className="text-xs whitespace-nowrap">
                {k.events} (events {k.firstSeq} to {k.lastSeq})
                <div className="text-muted-foreground">
                  dated {dateTime(k.firstEventAt)} to {dateTime(k.lastEventAt)}
                </div>
              </TableCell>
              <TableCell>
                {k.publicKeyPem ? (
                  <details className="text-xs">
                    <summary className="cursor-pointer text-muted-foreground">Show</summary>
                    <pre className="mt-2 rounded-lg bg-white/[0.03] p-2 font-mono text-[11px]">
                      <code>{k.publicKeyPem}</code>
                    </pre>
                  </details>
                ) : (
                  "—"
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
