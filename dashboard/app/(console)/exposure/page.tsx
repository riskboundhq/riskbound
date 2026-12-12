import type { Metadata } from "next";
import { Suspense } from "react";
import { Empty, Loading, Notice, PageHeader, SectionTitle } from "@/components/page-header";
import { AddToolExposure, ToolExposureRow } from "@/components/tool-exposure";
import { api, requireSession } from "@/lib/api";
import { can } from "@/lib/roles";

export const metadata: Metadata = { title: "Exposure" };

// What each tool reaches outside the organisation (ADR 0047): a customer,
// the public, money or data. A policy reads it as context.exposure. It is
// stated by the agent's code or read from the tool's name, and an admin
// can set it here, which wins over both.
export default function ExposurePage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Exposure"
        description="What each tool reaches outside your organisation. A policy can treat an action by who will see it, not only by its size."
      />
      <Suspense fallback={<Loading />}>
        <Tools />
      </Suspense>
    </div>
  );
}

// Checks the session and the role before showing anything. The backend
// refuses everyone but an admin, and the action checks again.
async function Tools() {
  const { role } = await requireSession();
  if (!can(role, "admin")) {
    return <Notice>What a tool exposes is set by admins.</Notice>;
  }
  const tools = await api.toolExposure();
  if (tools === null) {
    return <Notice>This Riskbound server is older than this page. Update it first.</Notice>;
  }
  const unknown = tools.filter((t) => t.source === "none").length;
  const guessed = tools.filter((t) => t.source === "guessed").length;

  return (
    <>
      <section className="space-y-3">
        <p className="max-w-3xl text-sm text-muted-foreground">
          Riskbound uses what you set here first, then what the agent&apos;s code states, then a
          guess from the tool&apos;s name. A guess reads the name and not what the tool does, so set
          every tool that matters.
          {unknown + guessed > 0 &&
            ` ${guessed} of the tools below ${guessed === 1 ? "is" : "are"} guessed and ${unknown} ${unknown === 1 ? "is" : "are"} not known.`}
        </p>
      </section>
      <section>
        <SectionTitle>Tools your agents used, and tools you set</SectionTitle>
        {tools.length === 0 ? (
          <Empty>No tool has been used in the last thirty days, and none is set.</Empty>
        ) : (
          <ul className="grid gap-3" data-testid="tool-exposures">
            {tools.map((t) => (
              <ToolExposureRow key={t.tool} row={t} />
            ))}
          </ul>
        )}
      </section>
      <section>
        <SectionTitle>Set a tool that is not listed</SectionTitle>
        <AddToolExposure />
      </section>
    </>
  );
}
