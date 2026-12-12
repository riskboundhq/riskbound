import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { JoinWithPasskey } from "@/components/passkey";
import { JoinWithPassword } from "@/components/password";
import { ApiError, callWithKey } from "@/lib/api";
import { dateTime } from "@/lib/format";

// Where a person lands from the link an admin sent them, or one they asked
// for after forgetting a password: they set a password or add a passkey,
// and are signed in (ADR 0040, ADR 0046). The link works once.

export const metadata: Metadata = {
  title: "Set up your sign-in",
  robots: { index: false, follow: false },
  // The link is in the address. It must not travel to another site.
  referrer: "no-referrer",
};

export default function JoinPage({ params }: PageProps<"/join/[token]">) {
  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-10">
      <Image src="/signin-scene.webp" alt="" fill priority sizes="100vw" className="object-cover" />
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(0,0,0,0.5)_0%,rgba(0,0,0,0.3)_45%,rgba(0,0,0,0.7)_100%)]"
      />
      <div className="relative w-full max-w-sm rounded-2xl border border-white/10 bg-black/70 p-8 shadow-2xl backdrop-blur-md">
        <Image src="/riskbound-logo.png" alt="Riskbound" width={152} height={16} priority />
        <Suspense
          fallback={<p className="mt-8 text-sm text-muted-foreground">Checking the link…</p>}
        >
          <Join params={params} />
        </Suspense>
      </div>
    </main>
  );
}

interface Link {
  email: string;
  name: string;
  organisation: string;
  expiresAt: string;
}

async function Join({ params }: { params: PageProps<"/join/[token]">["params"] }) {
  const { token } = await params;
  let link: Link | null = null;
  let problem = "Riskbound could not be reached. Try again in a moment.";
  if (/^rbj_[A-Za-z0-9_-]{20,100}$/.test(token)) {
    try {
      link = await callWithKey<Link>(null, "/v1/people/links/look", {
        method: "POST",
        body: { link_token: token },
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 410) problem = `${err.message}.`;
      else if (err instanceof ApiError && err.status === 404) {
        problem = "This link is not known. Check that you copied all of it.";
      }
    }
  } else {
    problem = "This link is not known. Check that you copied all of it.";
  }

  // An older backend has no passwords: the page then offers a passkey only.
  const state = await callWithKey<{ password?: boolean }>(null, "/v1/people/sign-in").catch(
    () => null,
  );
  const password = state?.password === true;

  if (!link) {
    return (
      <>
        <h1 className="mt-8 text-2xl font-normal">This link does not work</h1>
        <p role="alert" className="mt-4 text-sm text-muted-foreground">
          {problem} An admin of your organisation can make you a new one on the People page.
        </p>
        <p className="mt-6 text-sm">
          <Link href="/login" className="underline underline-offset-4">
            Go to sign in
          </Link>
        </p>
      </>
    );
  }
  return (
    <>
      <h1 className="mt-8 text-2xl font-normal">Set up your sign-in</h1>
      <p className="mt-4 text-sm">
        {link.name}, this is for <span className="font-medium">{link.organisation}</span> on
        Riskbound, where you are {link.email}.
      </p>
      {password && (
        <>
          <h2 className="mt-8 text-base font-normal">Set a password</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            You sign in with your email address and this password. A password you had before stops
            working.
          </p>
          <JoinWithPassword token={token} />
          <h2 className="mt-10 text-base font-normal">Or add a passkey</h2>
        </>
      )}
      <p className="mt-2 text-sm text-muted-foreground">
        With a passkey your device checks you with a fingerprint, your face or a PIN. Nothing secret
        leaves your device, and there is nothing to remember.
      </p>
      <JoinWithPasskey token={token} />
      <p className="mt-6 text-xs text-muted-foreground">
        This link works once, until {dateTime(link.expiresAt)}.
      </p>
    </>
  );
}
