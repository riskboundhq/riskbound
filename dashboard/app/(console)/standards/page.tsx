import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, PageHeader } from "@/components/page-header";
import { Disclaimer } from "@/components/standards";
import { api } from "@/lib/api";

export const metadata: Metadata = { title: "Standards" };

export default function StandardsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Standards"
        description="How Riskbound controls map to the frameworks buyers and auditors ask about, with this workspace's records behind each item."
      />
      <Suspense fallback={<Loading rows={6} />}>
        <Frameworks />
      </Suspense>
    </div>
  );
}

async function Frameworks() {
  const list = await api.frameworks();
  return (
    <>
      <Disclaimer text={list.disclaimer} />
      <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {list.frameworks.map((f) => (
          <Link
            key={f.id}
            href={`/standards/${f.id}`}
            className="rounded-md border border-border bg-card p-4 transition-colors hover:border-foreground/30"
          >
            <p className="text-base">{f.name}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {f.edition} · mapping {f.catalogVersion}
            </p>
            <p className="mt-3 text-sm">
              {f.items} items: {f.coverage.full} covered, {f.coverage.partial} partly,{" "}
              {f.coverage.none} not covered
            </p>
          </Link>
        ))}
      </section>
    </>
  );
}
