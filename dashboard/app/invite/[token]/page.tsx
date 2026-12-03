import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { ApiError, callWithKey } from "@/lib/api";
import { InviteForm } from "./invite-form";

// Where an invite link lands (docs/adr/0023). The person names their
// organisation; that makes it and its first admin key, shown once.

export const metadata: Metadata = { title: "Your invite", robots: { index: false } };

export default function InvitePage({ params }: { params: Promise<{ token: string }> }) {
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
          fallback={<p className="mt-8 text-sm text-muted-foreground">Checking your invite…</p>}
        >
          <Invite params={params} />
        </Suspense>
      </div>
    </main>
  );
}

async function Invite({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let invite: { email: string; company: string };
  try {
    invite = await callWithKey(null, `/v1/invites/${encodeURIComponent(token)}`);
  } catch (err) {
    const gone = err instanceof ApiError && (err.status === 410 || err.status === 404);
    return (
      <>
        <h1 className="mt-8 text-2xl font-normal">This invite cannot be used</h1>
        <p role="status" className="mt-4 text-sm text-muted-foreground">
          {gone
            ? err.status === 410
              ? err.message
              : "The link is not a valid invite. Check that you copied all of it."
            : "Riskbound could not be reached. Try again in a moment."}
        </p>
        <p className="mt-6 text-sm">
          <Link href="/login" className="underline underline-offset-4">
            Sign in instead
          </Link>
        </p>
      </>
    );
  }
  return (
    <>
      <h1 className="mt-8 text-2xl font-normal">You are invited</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        This invite is for {invite.email}. Name your organisation to create it.
      </p>
      <InviteForm token={token} company={invite.company} />
    </>
  );
}
