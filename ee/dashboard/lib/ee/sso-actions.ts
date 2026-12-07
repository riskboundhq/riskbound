"use server";

import { createHash, randomBytes } from "node:crypto";
import { redirect } from "next/navigation";
import type { ActionState } from "@/app/actions";
import { ApiError, callWithKey } from "@/lib/api";
import { ssoCallbackUrl, ssoSamlUrl, writePendingSso } from "./sso";

// Enterprise: commercial licence, see ee/LICENSE.

// Starts a sign-in with SSO: asks the backend where this organisation's
// identity provider is, remembers what must come back, and sends the
// browser there. The callback is app/login/(ee)/sso/callback/route.ts.
export async function signInWithSso(_prev: ActionState, form: FormData): Promise<ActionState> {
  const organisation = String(form.get("organisation") ?? "").trim();
  if (!organisation) return { error: "Enter your organisation's sign-in name." };
  const redirectUri = ssoCallbackUrl();
  if (!redirectUri) return { error: "SSO is not set up on this dashboard. Use an admin key." };

  const opaque = () => randomBytes(32).toString("base64url");
  const state = opaque();
  const nonce = opaque();
  const verifier = opaque();
  // The backend says which protocol this organisation uses. For SAML it
  // also gives the id of the request, which must come back in the answer.
  let started: {
    authorizationUrl: string;
    protocol?: "oidc" | "saml";
    requestId?: string;
  };
  try {
    started = await callWithKey<typeof started>(null, "/v1/sso/sign-in/start", {
      method: "POST",
      body: {
        organisation,
        redirect_uri: redirectUri,
        saml_redirect_uri: ssoSamlUrl() ?? undefined,
        state,
        nonce,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      },
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      return { error: "No organisation signs in with that name." };
    }
    if (err instanceof ApiError && err.status === 402) {
      return {
        error: "This Riskbound server runs the Community edition, which has no SSO.",
      };
    }
    return {
      error: err instanceof ApiError ? err.message : "Riskbound could not be reached. Try again.",
    };
  }
  const saml = started.protocol === "saml";
  if (saml && !started.requestId) {
    return { error: "Riskbound could not start the sign-in. Try again." };
  }
  await writePendingSso(
    { organisation, state, nonce, verifier, requestId: started.requestId },
    { crossSitePost: saml },
  );
  redirect(started.authorizationUrl);
}
