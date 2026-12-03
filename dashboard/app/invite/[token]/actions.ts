"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ApiError, callWithKey } from "@/lib/api";
import { seal, writeSession } from "@/lib/session";
import { WELCOME_COOKIE, WELCOME_SECONDS } from "@/app/welcome/cookie";

export interface AcceptState {
  error?: string;
}

// Accepts an invite: makes the organisation and its first admin key, signs
// the person in with it and sends them to the page that shows the key (docs/adr/0023). The token in the link is the
// proof; the backend checks it.
export async function acceptInvite(_prev: AcceptState, form: FormData): Promise<AcceptState> {
  const token = String(form.get("token") ?? "");
  const organisation = String(form.get("organisation") ?? "").trim();
  const actor = String(form.get("actor") ?? "").trim();
  if (!organisation) return { error: "Enter the name of your organisation." };
  if (!actor) return { error: "Enter your name. It is recorded on every approval you make." };

  let adminKey: string;
  try {
    const made = await callWithKey<{ admin_key: string }>(
      null,
      `/v1/invites/${encodeURIComponent(token)}/accept`,
      { method: "POST", body: { organisation } },
    );
    adminKey = made.admin_key;
  } catch (err) {
    if (
      err instanceof ApiError &&
      (err.status === 409 || err.status === 410 || err.status === 404)
    ) {
      return { error: err.message };
    }
    return { error: "Riskbound could not be reached. Try again." };
  }

  await writeSession(adminKey, actor, "key");
  // The key is shown once, on the next page. It travels there in an
  // encrypted, httpOnly cookie that lasts a few minutes: accepting the
  // invite re-renders this page, where the invite is now used, so the key
  // cannot be shown here.
  (await cookies()).set(
    WELCOME_COOKIE,
    seal({ adminKey, expiresAt: Date.now() + WELCOME_SECONDS * 1000 }),
    {
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
      path: "/welcome",
      maxAge: WELCOME_SECONDS,
    },
  );
  redirect("/welcome");
}
