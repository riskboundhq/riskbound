import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { ApiError, callWithKey } from "@/lib/api";
import {
  SIGNED_IN_PAGE,
  ssoActor,
  ssoSamlUrl,
  takePendingSso,
  type FinishedSso,
} from "@/lib/ee/sso";
import { toRole } from "@/lib/roles";
import { writeSession } from "@/lib/session";

// Enterprise: commercial licence, see ee/LICENSE.
//
// A SAML identity provider posts its answer here, from its own site. The
// answer goes to the backend with the id of the request this browser
// started, and the backend checks all of it: the signature, who it is
// from, who it is for, that it answers that request, its time limits and
// that it was not used before (docs/adr/0016 in the backend). Nothing here
// reads the answer. This route only checks that the browser is the one
// that asked, by the RelayState and the sign-in cookie.
//
// A sign-in the provider starts by itself has no such cookie and is
// refused.

export async function POST(request: NextRequest) {
  const fail = (reason: string) =>
    NextResponse.redirect(new URL(`/login/sso?error=${reason}`, request.url), 303);

  const pending = await takePendingSso();
  const redirectUri = ssoSamlUrl();
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail("failed");
  }
  const samlResponse = form.get("SAMLResponse");
  const relayState = form.get("RelayState");
  if (!pending?.requestId || !redirectUri) return fail("expired");
  if (typeof samlResponse !== "string" || typeof relayState !== "string") {
    return fail("failed");
  }
  if (!sameText(relayState, pending.state)) return fail("expired");

  let finished: FinishedSso;
  try {
    finished = await callWithKey<FinishedSso>(null, "/v1/sso/sign-in/saml/finish", {
      method: "POST",
      body: {
        organisation: pending.organisation,
        saml_response: samlResponse,
        request_id: pending.requestId,
        redirect_uri: redirectUri,
      },
    });
  } catch (err) {
    if (err instanceof ApiError && err.code === "no_role") return fail("no_role");
    return fail(err instanceof ApiError && err.status === 403 ? "forbidden" : "failed");
  }

  await writeSession(
    finished.token,
    ssoActor(finished.person),
    "sso",
    Date.parse(finished.expiresAt),
    toRole(finished.person.role),
  );
  return new NextResponse(SIGNED_IN_PAGE, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
