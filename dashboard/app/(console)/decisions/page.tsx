import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { DecisionsTable } from "@/components/decisions-table";
import { FilterLink, Loading, PageHeader } from "@/components/page-header";
import { api } from "@/lib/api";
import type { Outcome } from "@/lib/types";

export const metadata: Metadata = { title: "Decisions" };

const PAGE_SIZE = 50;
const FILTERS: Array<{ value?: Outcome; label: string }> = [
  { label: "All" },
  { value: "allow", label: "Allowed" },
  { value: "ask_human", label: "Asked a human" },
  { value: "dry_run", label: "Dry run" },
  { value: "block", label: "Blocked" },
];

export default function DecisionsPage({ searchParams }: PageProps<"/decisions">) {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Decisions"
        description="Every action an agent asked to take, newest first, with the rule that decided it."
      />
      <Suspense fallback={<Loading rows={8} />}>
        <Log searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Log({ searchParams }: { searchParams: PageProps<"/decisions">["searchParams"] }) {
  const params = await searchParams;
  const outcome = FILTERS.find((f) => f.value && f.value === params.outcome)?.value;
  const before = typeof params.before === "string" ? params.before : undefined;
  const rows = await api.decisions({ limit: PAGE_SIZE, outcome, before });
  const last = rows.at(-1);

  const href = (next: { outcome?: Outcome; before?: string }) => {
    const query = new URLSearchParams();
    if (next.outcome) query.set("outcome", next.outcome);
    if (next.before) query.set("before", next.before);
    const qs = query.toString();
    return qs ? `/decisions?${qs}` : "/decisions";
  };

  return (
    <div className="space-y-4">
      <nav aria-label="Filter by outcome" className="flex flex-wrap gap-x-5 gap-y-2">
        {FILTERS.map((f) => (
          <FilterLink key={f.label} href={href({ outcome: f.value })} current={f.value === outcome}>
            {f.label}
          </FilterLink>
        ))}
      </nav>
      <DecisionsTable rows={rows} />
      <div className="flex justify-between text-sm">
        {before ? (
          <Link href={href({ outcome })} className="text-muted-foreground hover:text-foreground">
            ← Newest
          </Link>
        ) : (
          <span />
        )}
        {rows.length === PAGE_SIZE && last && (
          <Link
            href={href({ outcome, before: last.createdAt })}
            className="text-muted-foreground hover:text-foreground"
          >
            Older →
          </Link>
        )}
      </div>
    </div>
  );
}
