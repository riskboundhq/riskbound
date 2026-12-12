"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { UNREACHABLE } from "@/lib/action-helpers";
import { ApiError, callWithKey } from "@/lib/api";
import { toRole } from "@/lib/roles";
import { seal, writeSession } from "@/lib/session";
import { WELCOME_COOKIE, WELCOME_SECONDS } from "@/app/welcome/cookie";

interface Made {
  admin_key: string;
  session?: {
    token: string;
    expiresAt: string;
    person: { email: string; name: string; role: string };
  } | null;
}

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
  const password = String(form.get("password") ?? "");
  if (password.length < 12) {
    return { error: "Choose a password of at least 12 characters." };
  }

  let adminKey: string;
  let person: Made["session"] = null;
  try {
    // The person making the organisation becomes its first admin and signs
    // in with this password from then on (ADR 0046).
    const made = await callWithKey<Made>(null, `/v1/invites/${encodeURIComponent(token)}/accept`, {
      method: "POST",
      body: { organisation, person: { name: actor, password } },
    });
    adminKey = made.admin_key;
    person = made.session ?? null;
  } catch (err) {
    if (
      err instanceof ApiError &&
      (err.status === 409 || err.status === 410 || err.status === 404 || err.status === 400)
    ) {
      return { error: err.message };
    }
    return { error: UNREACHABLE };
  }

  if (person) {
    // Signed in as themselves. The admin key is still shown once, on the
    // next page, for their agents and scripts.
    await writeSession(
      person.token,
      `${person.person.name} <${person.person.email}>`,
      "passkey",
      new Date(person.expiresAt).getTime(),
      toRole(person.person.role),
    );
  } else {
    // An older backend makes no person: the key signs them in, as before.
    await writeSession(adminKey, actor, "key");
  }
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
