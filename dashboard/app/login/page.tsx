import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { buttonVariants } from "@/components/ui/button";
import { backendEdition, setupState } from "@/lib/api";
import { DASHBOARD_EE } from "@/lib/edition";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <Image src="/riskbound-logo.png" alt="Riskbound" width={152} height={16} priority />
        <h1 className="mt-8 text-2xl font-normal">Sign in</h1>
        <Suspense fallback={null}>
          <FirstRunNote />
        </Suspense>
        <Suspense fallback={null}>
          <SignInNote searchParams={searchParams} />
        </Suspense>
        {DASHBOARD_EE && (
          <Suspense fallback={null}>
            <SsoLink />
          </Suspense>
        )}
        <h2 className="mt-10 text-base font-normal">With an admin API key</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The key is kept on the server in an encrypted cookie and never reaches this page&apos;s
          code.
        </p>
        <LoginForm />
      </div>
    </main>
  );
}

async function SignInNote({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  const { expired, sso_required: ssoRequired } = await searchParams;
  const text = ssoRequired
    ? "Your organisation now signs in with SSO. Admin keys are for machines."
    : expired
      ? "Your sign-in stopped working. It may have been revoked or ended. Sign in again."
      : null;
  if (!text) return null;
  return (
    <p role="status" className="mt-4 rounded-xl border border-border px-3 py-2 text-sm">
      {text}
    </p>
  );
}

// A self-hosted install that is not set up yet points to the first-run page.
async function FirstRunNote() {
  const state = await setupState();
  if (state?.mode !== "self_host" || state.done) return null;
  return (
    <p role="status" className="mt-4 rounded-md border border-amber-400/40 px-3 py-2 text-sm">
      This install is not set up yet.{" "}
      <Link href="/setup" className="underline underline-offset-4">
        Start first-run setup
      </Link>
      .
    </p>
  );
}

// Single sign-on is Enterprise. The link shows only when this dashboard was
// built with ee/ (the SSO pages are there) and the backend runs SSO.
async function SsoLink() {
  const edition = await backendEdition();
  if (!edition?.features.includes("sso")) return null;
  return (
    <p className="mt-6">
      <Link href="/login/sso" className={buttonVariants({ size: "lg", className: "w-full" })}>
        Sign in with SSO
      </Link>
    </p>
  );
}
