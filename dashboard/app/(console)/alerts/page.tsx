import type { Metadata } from "next";
import { Suspense } from "react";
import { AlertEmailForm } from "@/components/alert-email";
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
  const [{ role }, alerts, rules, email] = await Promise.all([
    requireSession(),
    api.alerts(),
    api.alertRules(),
    api.alertEmail(),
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
      {/* Only where this server sends alert emails. */}
      {email.available && (
        <section className="space-y-3">
          <div>
            <h2 className="text-lg">Email</h2>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
              When an alert opens, Riskbound emails your team once. The email says what happened and
              which agent, never the details of an action. Every change here is recorded.
            </p>
          </div>
          <AlertEmailForm email={email} canChange={can(role, "admin")} />
        </section>
      )}
    </div>
  );
}
