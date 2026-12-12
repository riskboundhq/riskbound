import type { Metadata } from "next";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-4 text-center">
      <h1 className="text-3xl">Page not found</h1>
      <p className="max-w-md text-sm leading-relaxed text-muted-foreground">
        There is nothing at this address. It may have been moved or removed.
      </p>
      <Link href="/" className={buttonVariants()}>
        Go to the overview
      </Link>
    </main>
  );
}
