import type { Metadata } from "next";
import { Suspense } from "react";
import { AlertRulesForm } from "@/components/alert-rules";
import { AlertsList } from "@/components/alerts-list";
import { LiveRefresh } from "@/components/live-refresh";
import { Loading, PageHeader } from "@/components/page-header";
import { api, requireSession } from "@/lib/api";
import { can } from "@/lib/roles";

export const metadata: Metadata = { title: "Alerts" };

export default function AlertsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Alerts"
        description="Things a person should look at. An alert is raised once and stays open until someone resolves it."
      >
        <LiveRefresh />
      </PageHeader>
      <Suspense fallback={<Loading />}>
        <Alerts />
      </Suspense>
    </div>
  );
}

async function Alerts() {
  const [{ role }, alerts, rules] = await Promise.all([
    requireSession(),
    api.alerts(),
    api.alertRules(),
  ]);
  return (
    <div className="space-y-10">
      <AlertsList
        open={alerts.open}
        openCount={alerts.openCount}
        resolved={alerts.resolved}
        canResolve={can(role, "approve")}
      />
      <section className="space-y-3">
        <div>
          <h2 className="text-lg">Rules</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            What raises an alert. An alert never changes what an agent may do: a policy does that.
            Every change to these rules is recorded.
          </p>
        </div>
        <AlertRulesForm rules={rules} canChange={can(role, "admin")} />
      </section>
    </div>
  );
}
