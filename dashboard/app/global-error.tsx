"use client";

import "./globals.css";
import { Button } from "@/components/ui/button";

// Shown when the layout itself fails, so it brings its own html and body.
// The cause stays in the server log: nothing about it is shown here.
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full">
        <title>Something went wrong | Riskbound</title>
        <main
          role="alert"
          className="flex min-h-screen flex-col items-center justify-center gap-4 px-4 text-center"
        >
          <h1 className="text-3xl">Something went wrong</h1>
          <p className="max-w-md text-sm leading-relaxed text-muted-foreground">
            This page could not be loaded. Riskbound may be unreachable.
          </p>
          <Button type="button" onClick={() => retry()}>
            Try again
          </Button>
        </main>
      </body>
    </html>
  );
}
