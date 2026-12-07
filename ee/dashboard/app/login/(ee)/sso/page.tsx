import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { SsoForm } from "./sso-form";

// Sign-in with the organisation's identity provider. Enterprise: commercial
// licence, see ee/LICENSE. The Community sign-in page links here only when
// this page is in the build and the backend runs SSO.

export const metadata: Metadata = { title: "Sign in with SSO" };

export default function SsoLoginPage({ searchParams }: PageProps<"/login/sso">) {
  return (
    <main className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <Image src="/riskbound-logo.png" alt="Riskbound" width={152} height={15} priority />
        <h1 className="mt-8 text-2xl font-normal">Sign in with SSO</h1>
        <Suspense fallback={null}>
          <ErrorNote searchParams={searchParams} />
        </Suspense>
        <p className="mt-4 text-sm text-muted-foreground">
          With your organisation&apos;s identity provider. Approvals you make are recorded under the
          name and email it gives.
        </p>
        <SsoForm />
        <p className="mt-8 text-sm text-muted-foreground">
          <Link href="/login" className="underline underline-offset-4">
            Sign in with an admin API key instead
          </Link>
        </p>
      </div>
    </main>
  );
}

const SSO_ERRORS: Record<string, string> = {
  denied: "The identity provider did not sign you in. Try again.",
  expired: "That sign-in took too long or was started elsewhere. Try again.",
  no_role:
    "This account has no role here. Ask an admin to give one of its groups a role in the sign-in settings.",
  forbidden: "Your account may not sign in to this organisation. Ask your admin.",
  failed: "SSO sign-in did not complete. Try again, or ask your admin to check the settings.",
};

async function ErrorNote({
  searchParams,
}: {
  searchParams: PageProps<"/login/sso">["searchParams"];
}) {
  const { error } = await searchParams;
  if (typeof error !== "string") return null;
  return (
    <p role="status" className="mt-4 rounded-xl border border-border px-3 py-2 text-sm">
      {SSO_ERRORS[error] ?? SSO_ERRORS.failed}
    </p>
  );
}
