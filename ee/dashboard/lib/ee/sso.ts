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
  // SAML only: the id of the request this browser started. The provider's
  // answer must name it.
  requestId?: string;
  expiresAt: number;
}

// Where the identity provider sends people back after SSO sign-in. Built
// from DASHBOARD_URL, this dashboard's own public address. The backend must
// list the same address in SSO_REDIRECT_URIS. Null when SSO is not set up.
export function ssoCallbackUrl(): string | null {
  const base = process.env.DASHBOARD_URL;
  return base ? `${base.replace(/\/+$/, "")}/login/sso/callback` : null;
}

// Where a SAML identity provider posts its answer. The backend must list
// it in SSO_REDIRECT_URIS too, and the provider must be given it as the
// assertion consumer service URL.
export function ssoSamlUrl(): string | null {
  const base = process.env.DASHBOARD_URL;
  return base ? `${base.replace(/\/+$/, "")}/login/sso/saml` : null;
}

// `crossSitePost` is for SAML. The provider sends the browser back with a
// POST from its own site, and a Lax cookie does not travel with that. The
// cookie has to, because it is what ties the answer to the browser that
// asked: without it, someone could sign a victim's browser in as
// themselves. SameSite=None needs Secure, which browsers also accept on
// localhost.
export async function writePendingSso(
  pending: Omit<PendingSso, "expiresAt">,
  options: { crossSitePost?: boolean } = {},
): Promise<void> {
  (await cookies()).set(
    PENDING_COOKIE,
    seal({ ...pending, expiresAt: Date.now() + PENDING_SECONDS * 1000 }),
    {
      httpOnly: true,
      sameSite: options.crossSitePost ? "none" : "lax",
      secure: options.crossSitePost ? true : process.env.NODE_ENV === "production",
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

// What the backend returns when a sign-in is finished, by either protocol.
export interface FinishedSso {
  token: string;
  expiresAt: string;
  // The role is missing on a backend from before roles: everyone who signed
  // in there was an admin.
  person: { name: string | null; email: string | null; subject: string; role?: string };
}

// How a signed-in person is written in records made from the dashboard.
export function ssoActor(person: FinishedSso["person"]): string {
  const { name, email, subject } = person;
  return name && email ? `${name} <${email}>` : (email ?? name ?? subject);
}

// The page shown once the session cookie is set. That cookie is
// SameSite=Strict, and the request that set it started at the identity
// provider, so a redirect from here would arrive without it. A page that
// moves on by itself starts a same-site navigation instead.
export const SIGNED_IN_PAGE =
  '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/">' +
  '<title>Signed in</title><p>Signed in. <a href="/">Continue</a></p>';
