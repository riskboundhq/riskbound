import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { ApiError, callWithKey } from "@/lib/api";
import { ssoCallbackUrl, takePendingSso } from "@/lib/ee/sso";
import { toRole } from "@/lib/roles";
import { writeSession } from "@/lib/session";

// Enterprise: commercial licence, see ee/LICENSE.
//
// The identity provider sends the browser back here with a code. The code,
// the PKCE verifier and the nonce go to the backend, which checks the ID
// token and opens a session that names the person (docs/adr/0016 in the
// backend). Nothing here trusts the query string beyond the state check.

interface Finished {
  token: string;
  expiresAt: string;
  // The role is missing on a backend from before roles: everyone who signed
  // in there was an admin.
  person: { name: string | null; email: string | null; subject: string; role?: string };
}

export async function GET(request: NextRequest) {
  const fail = (reason: string) =>
    NextResponse.redirect(new URL(`/login/sso?error=${reason}`, request.url), 303);

  const pending = await takePendingSso();
  const params = request.nextUrl.searchParams;
  const redirectUri = ssoCallbackUrl();
  if (!pending || !redirectUri) return fail("expired");
  if (params.get("error")) return fail("denied");
  const state = params.get("state") ?? "";
  const code = params.get("code");
  if (!code || !sameText(state, pending.state)) return fail("expired");

  let finished: Finished;
  try {
    finished = await callWithKey<Finished>(null, "/v1/sso/sign-in/finish", {
      method: "POST",
      body: {
        organisation: pending.organisation,
        code,
        code_verifier: pending.verifier,
        redirect_uri: redirectUri,
        nonce: pending.nonce,
      },
    });
  } catch (err) {
    // The person is known, but none of their groups gives a role here.
    if (err instanceof ApiError && err.code === "no_role") return fail("no_role");
    return fail(err instanceof ApiError && err.status === 403 ? "forbidden" : "failed");
  }

  const { name, email, subject } = finished.person;
  const actor = name && email ? `${name} <${email}>` : (email ?? name ?? subject);
  await writeSession(
    finished.token,
    actor,
    "sso",
    Date.parse(finished.expiresAt),
    toRole(finished.person.role),
  );

  // The session cookie is SameSite=Strict, and this request started at the
  // identity provider, so a redirect from here would arrive without it. A
  // page that moves on by itself starts a same-site navigation instead.
  return new NextResponse(
    '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/">' +
      '<title>Signed in</title><p>Signed in. <a href="/">Continue</a></p>',
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
