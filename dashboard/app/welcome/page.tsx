import type { Metadata } from "next";
import Image from "next/image";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { Button } from "@/components/ui/button";
import { unseal } from "@/lib/session";
import { finishWelcome } from "./actions";
import { WELCOME_COOKIE } from "./cookie";
import { CopyKey } from "./copy-key";

// Shown once, right after an invite is accepted (docs/adr/0023): the new
// organisation's first admin key. The key comes from a short-lived encrypted
// cookie and is forgotten when the person goes on to the dashboard.

export const metadata: Metadata = { title: "Your admin key", robots: { index: false } };

export default function WelcomePage() {
  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-10">
      <Image src="/signin-scene.webp" alt="" fill priority sizes="100vw" className="object-cover" />
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(0,0,0,0.5)_0%,rgba(0,0,0,0.3)_45%,rgba(0,0,0,0.7)_100%)]"
      />
      <div className="relative w-full max-w-sm rounded-2xl border border-white/10 bg-black/70 p-8 shadow-2xl backdrop-blur-md">
        <Image src="/riskbound-logo.png" alt="Riskbound" width={152} height={16} priority />
        <Suspense fallback={null}>
          <Key />
        </Suspense>
      </div>
    </main>
  );
}

async function Key() {
  await connection();
  const value = (await cookies()).get(WELCOME_COOKIE)?.value;
  const welcome = value ? unseal<{ adminKey: string; expiresAt: number }>(value) : null;
  // Nothing to show: already stored, expired, or opened directly.
  if (!welcome) redirect("/");
  return (
    <div className="mt-8 grid gap-4">
      <h1 className="text-2xl font-normal">Your organisation is ready</h1>
      <h2 className="text-base font-normal">Your admin key</h2>
      <p className="text-sm text-muted-foreground">
        Store it now, in a password manager. It is shown this once: only its hash is kept, so nobody
        can show it to you again. It is for your agents and scripts: you sign in to this dashboard
        with your email address and the password you just chose.
      </p>
      <code className="break-all rounded-xl border border-border bg-black/60 px-3 py-3 text-sm">
        {welcome.adminKey}
      </code>
      <CopyKey value={welcome.adminKey} />
      <form action={finishWelcome} className="grid">
        <Button type="submit" size="lg">
          I have stored it. Open the dashboard
        </Button>
      </form>
    </div>
  );
}
