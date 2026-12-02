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
import { api } from "@/lib/api";
import { dateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Policies" };

export default function PoliciesPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Policies"
        description="Policy versions are never edited. A change is a new version, and only one is live."
      >
        <Link href="/policies/new" className={buttonVariants()}>
          New version
        </Link>
      </PageHeader>
      <Suspense fallback={<Loading />}>
        <List />
      </Suspense>
    </div>
  );
}

async function List() {
  const versions = await api.policies();
  if (versions.length === 0)
    return <Empty>No policy yet. Every action is blocked until one is live.</Empty>;
  return (
    <div className="overflow-x-auto rounded-md border border-border">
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
                  <span className="inline-flex h-5 items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 font-mono text-[11px] text-emerald-300">
                    live
                  </span>
                ) : (
                  <span className="font-mono text-[11px] text-muted-foreground">stored</span>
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
