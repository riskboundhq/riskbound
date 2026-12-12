import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { ForgotForm } from "@/components/password";
import { callWithKey } from "@/lib/api";

// A person who forgot their password asks for a new link here (ADR 0046).
// Where the server emails links, one is sent to the address if it is a
// person's. Where it does not, an admin makes the link.

export const metadata: Metadata = {
  title: "Forgot your password",
  robots: { index: false, follow: false },
};

export default function ForgotPage() {
  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-10">
      <Image src="/signin-scene.webp" alt="" fill priority sizes="100vw" className="object-cover" />
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(0,0,0,0.5)_0%,rgba(0,0,0,0.3)_45%,rgba(0,0,0,0.7)_100%)]"
      />
      <div className="relative w-full max-w-sm rounded-2xl border border-white/10 bg-black/70 p-8 shadow-2xl backdrop-blur-md">
        <Image src="/riskbound-logo.png" alt="Riskbound" width={152} height={16} priority />
        <h1 className="mt-8 text-2xl font-normal">Forgot your password</h1>
        <p className="mt-4 text-sm text-muted-foreground">
          A new link lets you set a new password. Your old one stops working when you do.
        </p>
        <Suspense fallback={null}>
          <Form />
        </Suspense>
        <p className="mt-6 text-sm">
          <Link href="/login" className="underline underline-offset-4">
            Back to sign in
          </Link>
        </p>
      </div>
    </main>
  );
}

async function Form() {
  // Asked on each visit: what the server can do is not known when the
  // dashboard is built.
  await connection();
  const state = await callWithKey<{ reset_by_email?: boolean }>(null, "/v1/people/sign-in").catch(
    () => null,
  );
  return <ForgotForm byEmail={state?.reset_by_email === true} />;
}
