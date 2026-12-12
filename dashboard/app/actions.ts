"use server";

import { redirect } from "next/navigation";
import { actor, message, run } from "@/lib/action-helpers";
import { ApiError, api, callWithKey } from "@/lib/api";
import { clearSession, readSession, writeSession } from "@/lib/session";
import type { Tenant } from "@/lib/types";

// Signing in and out, approvals and the kill switch. The actions of each
// other area are in app/actions/.
//
// Every action re-checks the session itself. Actions can be called directly
// with a POST, so the page that shows the button proves nothing.

export interface ActionState {
  error?: string;
}

export async function signIn(_prev: ActionState, form: FormData): Promise<ActionState> {
  const apiKey = String(form.get("apiKey") ?? "").trim();
  const actor = String(form.get("actor") ?? "").trim();
  if (!apiKey.startsWith("rb_")) return { error: "Paste a Riskbound API key. It starts with rb_." };
  if (!actor) return { error: "Enter your name. It is recorded on every approval you make." };

  try {
    // Only an admin key can read the tenant, so this checks the role too.
    await callWithKey<Tenant>(apiKey, "/v1/tenant");
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      return { error: "That key is unknown or revoked." };
    }
    if (err instanceof ApiError && err.code === "sso_required") {
      return { error: "Your organisation signs in with SSO. Use Sign in with SSO." };
    }
    if (err instanceof ApiError && err.code === "person_required") {
      return {
        error:
          "People of your organisation sign in with a passkey. Use Sign in with a passkey. Admin keys are for machines.",
      };
    }
    if (err instanceof ApiError && err.status === 403) {
      return { error: "That is an agent key. Sign in with an admin key." };
    }
    return { error: message(err) };
  }

  await writeSession(apiKey, actor, "key");
  // Only the first-run page may ask to come back. Anything else goes home,
  // so the field cannot send anyone to another site.
  redirect(form.get("next") === "/setup" ? "/setup" : "/");
}

export async function signOut(): Promise<void> {
  const session = await readSession();
  // End the SSO session at the backend too, so the token is dead even if
  // the cookie were copied. Signing out here goes ahead either way. Only an
  // Enterprise backend makes SSO sessions.
  if (session?.kind === "sso") {
    await callWithKey(session.apiKey, "/v1/sso/sign-out", { method: "POST" }).catch(() => null);
  }
  if (session?.kind === "passkey") {
    await callWithKey(session.apiKey, "/v1/people/sign-out", { method: "POST" }).catch(() => null);
  }
  await clearSession();
  redirect("/login");
}

export async function resolveApproval(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const id = String(form.get("id") ?? "");
  const approve = form.get("decision") === "approve";
  const note = String(form.get("note") ?? "").trim() || undefined;
  return run(() => api.resolveApproval(id, approve, by, note));
}

export async function setKillSwitch(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  const on = form.get("on") === "true";
  const reason = String(form.get("reason") ?? "").trim() || undefined;
  return run(() => api.setKillSwitch(on, by, reason));
}
