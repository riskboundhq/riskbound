import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { buttonVariants } from "@/components/ui/button";
import { backendEdition, setupState } from "@/lib/api";
import { DASHBOARD_EE } from "@/lib/edition";
import { PasskeySignIn } from "@/components/passkey";
import { PasswordSignIn } from "@/components/password";
import { callWithKey } from "@/lib/api";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-10">
      {/* The scene behind the form, with a dark overlay so the form reads. */}
      <Image src="/signin-scene.webp" alt="" fill priority sizes="100vw" className="object-cover" />
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(0,0,0,0.5)_0%,rgba(0,0,0,0.3)_45%,rgba(0,0,0,0.7)_100%)]"
      />
      <div className="relative w-full max-w-sm rounded-2xl border border-white/10 bg-black/70 p-8 shadow-2xl backdrop-blur-md">
        <Image src="/riskbound-logo.png" alt="Riskbound" width={152} height={16} priority />
        <h1 className="mt-8 text-2xl font-normal">Sign in</h1>
        <Suspense fallback={null}>
          <FirstRunNote />
        </Suspense>
        <Suspense fallback={null}>
          <SignInNote searchParams={searchParams} />
        </Suspense>
        <Suspense fallback={null}>
          <Password />
        </Suspense>
        <Suspense fallback={null}>
          <Passkey />
        </Suspense>
        {DASHBOARD_EE && (
          <Suspense fallback={null}>
            <SsoLink />
          </Suspense>
        )}
        {/* An admin key is for machines and for first setup, so it sits
            out of the way of people signing in as themselves. */}
        <details className="mt-10 text-sm" data-testid="key-sign-in">
          <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:underline">
            Sign in with an admin API key
          </summary>
          <p className="mt-3 text-sm text-muted-foreground">
            For first setup and for machines. The key is kept on the server in an encrypted cookie
            and never reaches this page&apos;s code.
          </p>
          <LoginForm />
        </details>
      </div>
    </main>
  );
}

async function SignInNote({ searchParams }: { searchParams: PageProps<"/login">["searchParams"] }) {
  const {
    expired,
    sso_required: ssoRequired,
    person_required: personRequired,
  } = await searchParams;
  const text = ssoRequired
    ? "Your organisation now signs in with SSO. Admin keys are for machines."
    : personRequired
      ? "People of your organisation now sign in as themselves. Admin keys are for machines."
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
    <p className="mt-3">
      <Link
        href="/login/sso"
        className={buttonVariants({ size: "lg", variant: "outline", className: "w-full" })}
      >
        Sign in with SSO
      </Link>
    </p>
  );
}

// Sign-in with an email address and a password (ADR 0046). An older
// backend does not say it has it, and the form is then left out.
async function Password() {
  const state = await callWithKey<{ password?: boolean }>(null, "/v1/people/sign-in").catch(
    () => null,
  );
  if (!state?.password) return null;
  return <PasswordSignIn />;
}

// Sign-in with a passkey, where the backend has it set up. People are added
// by an admin on the People page; nobody signs themselves up here.
async function Passkey() {
  const state = await callWithKey<{ available: boolean }>(null, "/v1/people/sign-in").catch(
    () => null,
  );
  if (!state?.available) return null;
  return <PasskeySignIn />;
}
