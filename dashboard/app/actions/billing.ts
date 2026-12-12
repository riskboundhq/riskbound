"use server";

import { redirect } from "next/navigation";
import type { ActionState } from "@/app/actions";
import { actor, message } from "@/lib/action-helpers";
import { api } from "@/lib/api";

// Billing (ADR 0051). Sends the person to Stripe's own page. The link
// comes from our backend, and is followed only if it is Stripe's.
export async function openBilling(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await actor();
  let url: string;
  try {
    url = (await api.billingLink(form.get("kind") === "portal" ? "portal" : "checkout", by)).url;
  } catch (err) {
    return { error: message(err) };
  }
  let host = "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:") host = parsed.hostname;
  } catch {
    host = "";
  }
  if (host !== "stripe.com" && !host.endsWith(".stripe.com")) {
    return { error: "The payment page's address was not Stripe's. Nothing was opened." };
  }
  redirect(url);
}
