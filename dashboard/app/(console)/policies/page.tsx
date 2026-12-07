import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Empty, Loading, PageHeader } from "@/components/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { buttonVariants } from "@/components/ui/button";
import { api, requireSession } from "@/lib/api";
import { can } from "@/lib/roles";
import { dateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Policies" };

export default function PoliciesPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Policies"
        description="Policy versions are never edited. A change is a new version, and only one is live."
      >
        <Suspense fallback={null}>
          <NewVersionLink />
        </Suspense>
      </PageHeader>
      <Suspense fallback={<Loading />}>
        <List />
      </Suspense>
    </div>
  );
}

// Only an admin may store a version. Everyone else may still open the
// editor to try requests against a draft, which records nothing.
async function NewVersionLink() {
  const { role } = await requireSession();
  return can(role, "admin") ? (
    <Link href="/policies/new" className={buttonVariants()}>
      New version
    </Link>
  ) : (
    <Link href="/policies/new" className={buttonVariants({ variant: "outline" })}>
      Try a request
    </Link>
  );
}

async function List() {
  const versions = await api.policies();
  if (versions.length === 0)
    return <Empty>No policy yet. Every action is blocked until one is live.</Empty>;
  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Version</TableHead>
            <TableHead>State</TableHead>
            <TableHead>Note</TableHead>
            <TableHead>Fingerprint</TableHead>
            <TableHead>Created</TableHead>
            <TableHead>Went live</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {versions.map((p) => (
            <TableRow key={p.version}>
              <TableCell className="font-mono">
                <Link
                  href={`/policies/${p.version}`}
                  className="underline-offset-4 hover:underline"
                >
                  v{p.version}
                </Link>
              </TableCell>
              <TableCell>
                {p.active ? (
                  <span className="text-[13px] text-foreground">Live</span>
                ) : (
                  <span className="text-[13px] text-muted-foreground">Stored</span>
                )}
              </TableCell>
              <TableCell className="text-sm">{p.note ?? "—"}</TableCell>
              <TableCell className="font-mono text-xs text-muted-foreground">
                {p.sourceHash.slice(0, 12)}
              </TableCell>
              <TableCell className="font-mono text-xs text-muted-foreground whitespace-nowrap">
                {dateTime(p.createdAt)}
              </TableCell>
              <TableCell className="font-mono text-xs text-muted-foreground whitespace-nowrap">
                {p.activatedAt ? dateTime(p.activatedAt) : "—"}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
