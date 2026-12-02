"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

// Re-reads the page's data every few seconds while the tab is visible, so a
// new approval shows up without a reload.
export function LiveRefresh({ seconds = 10 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, seconds * 1000);
    return () => clearInterval(id);
  }, [router, seconds]);
  return (
    <span className="inline-flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
      <span className="size-1.5 animate-pulse rounded-full bg-emerald-400" aria-hidden="true" />
      live
    </span>
  );
}
