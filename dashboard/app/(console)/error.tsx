"use client";

import { Notice, PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";

// Shown in place of a console page that failed to load. The cause stays in
// the server log: nothing about it is shown here.
export default function ConsoleError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="space-y-6" role="alert">
      <PageHeader
        title="Something went wrong"
        description="This page could not be loaded. Riskbound may be unreachable."
      />
      <Notice>Nothing was changed. Try again in a moment.</Notice>
      <Button type="button" onClick={() => retry()}>
        Try again
      </Button>
    </div>
  );
}
