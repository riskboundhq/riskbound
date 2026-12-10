import type { Metadata } from "next";
import { Suspense } from "react";
import { BenchmarkBox, LossFiguresTable, LossesTable, RecordLossForm } from "@/components/losses";
import { Empty, Loading, Notice, PageHeader, SectionTitle } from "@/components/page-header";
import { api, requireSession } from "@/lib/api";
import { can } from "@/lib/roles";

export const metadata: Metadata = { title: "Losses" };

const WINDOW_DAYS = 90;

// What a failure cost (ADR 0043). A person records a loss an agent's action
// caused. Riskbound does not find losses: it keeps what it is told, ties it
// to the decision when there was one, and adds it up.
export default function LossesPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Losses"
        description="What a failure cost. Record a loss an agent's action caused, how much came back, and which decision it was. The figures feed the risk price and the insurer pack."
      />
      <Suspense fallback={<Loading />}>
        <Losses />
      </Suspense>
    </div>
  );
}

async function Losses() {
  const { role } = await requireSession();
  const admin = can(role, "admin");
  const [losses, figures, agents, optIn] = await Promise.all([
    api.losses(),
    api.lossFigures(WINDOW_DAYS),
    admin ? api.agents().catch(() => []) : Promise.resolve([]),
    admin ? api.benchmarkOptIn() : Promise.resolve(null),
  ]);
  if (losses === null) {
    return <Notice>This Riskbound server is older than the Losses page. Update it first.</Notice>;
  }
  const benchmark = optIn?.on ? await api.benchmark(WINDOW_DAYS) : null;

  return (
    <>
      {admin && (
        <section>
          <SectionTitle>Record a loss</SectionTitle>
          <RecordLossForm agents={agents.map((a) => a.key)} />
        </section>
      )}
      <section>
        <SectionTitle>By agent, last {WINDOW_DAYS} days</SectionTitle>
        {figures.length > 0 ? (
          <LossFiguresTable figures={figures} />
        ) : (
          <Empty>No loss is on record for the last {WINDOW_DAYS} days.</Empty>
        )}
        <p className="mt-3 max-w-2xl text-xs leading-relaxed text-muted-foreground">
          These are the losses recorded here, and nobody has checked that every loss was. An empty
          list is not proof that nothing was lost.
        </p>
      </section>
      <section>
        <SectionTitle>Every loss</SectionTitle>
        {losses.length > 0 ? (
          <LossesTable losses={losses} canChange={admin} />
        ) : (
          <Empty>Nothing recorded yet.</Empty>
        )}
      </section>
      {admin && optIn && (
        <section>
          <SectionTitle>How you compare</SectionTitle>
          <BenchmarkBox on={optIn.on} benchmark={benchmark} />
        </section>
      )}
    </>
  );
}
