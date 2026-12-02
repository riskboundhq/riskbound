import "server-only";
import { cookies } from "next/headers";
import { seal, unseal } from "@/lib/session";

// SSO sign-in for the dashboard. Enterprise: commercial licence, see
// ee/LICENSE. Copied into dashboard/lib/ee/ at build time by
// dashboard/scripts/ee-overlay.mjs.

// A sign-in with SSO in progress, between leaving for the identity provider
// and coming back. Lax, so it comes back with the provider's redirect.
const PENDING_COOKIE = "rb_sso";
const PENDING_SECONDS = 10 * 60;

export interface PendingSso {
  organisation: string;
  state: string;
  nonce: string;
  verifier: string;
  expiresAt: number;
}

// Where the identity provider sends people back after SSO sign-in. Built
// from DASHBOARD_URL, this dashboard's own public address. The backend must
// list the same address in SSO_REDIRECT_URIS. Null when SSO is not set up.
export function ssoCallbackUrl(): string | null {
  const base = process.env.DASHBOARD_URL;
  return base ? `${base.replace(/\/+$/, "")}/login/sso/callback` : null;
}

export async function writePendingSso(pending: Omit<PendingSso, "expiresAt">): Promise<void> {
  (await cookies()).set(
    PENDING_COOKIE,
    seal({ ...pending, expiresAt: Date.now() + PENDING_SECONDS * 1000 }),
    {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/login/sso",
      maxAge: PENDING_SECONDS,
    },
  );
}

// Reads the sign-in in progress and forgets it, so it is used once.
export async function takePendingSso(): Promise<PendingSso | null> {
  const store = await cookies();
  const value = store.get(PENDING_COOKIE)?.value;
  store.delete({ name: PENDING_COOKIE, path: "/login/sso" });
  return value ? unseal<PendingSso>(value) : null;
}
