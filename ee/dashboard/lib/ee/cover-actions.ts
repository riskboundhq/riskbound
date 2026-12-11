"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { ApiError } from "@/lib/api";
import { can } from "@/lib/roles";
import { readSession } from "@/lib/session";
import { coverApi } from "./cover";

// Enterprise: commercial licence, see ee/LICENSE.
//
// The changes the Cover page makes (ADR 0044). Everything this file exports
// is an endpoint anyone can POST to, so each action checks the session and
// the role itself, and takes the actor from the session. The backend is the
// real validator: the checks here only catch what is plainly wrong.

export interface CoverState {
  error?: string;
  done?: string;
}

const NOT_ADMIN = "Cover and claims are for admins.";
const UNREACHABLE = "Riskbound could not be reached. Try again.";

function message(err: unknown): string {
  if (err instanceof ApiError && err.status === 402) {
    return "This Riskbound server runs the Community edition, which has no cover or claims.";
  }
  return err instanceof ApiError ? err.message : UNREACHABLE;
}

// The signed-in admin's name, or null for a person who is not an admin.
async function adminActor(): Promise<string | null> {
  const session = await readSession();
  if (!session) redirect("/login");
  return can(session.role, "admin") ? session.actor : null;
}

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

function toMinor(value: string): number | null {
  const plain = value.replace(/,/g, "");
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(plain)) return null;
  return Math.round(Number(plain) * 100);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

async function run(work: (by: string) => Promise<unknown>, done?: string): Promise<CoverState> {
  const by = await adminActor();
  if (!by) return { error: NOT_ADMIN };
  try {
    await work(by);
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return done ? { done } : {};
}

export async function createCover(_prev: CoverState, form: FormData): Promise<CoverState> {
  const perAction = toMinor(text(form, "per_action"));
  const term = toMinor(text(form, "term"));
  const excess = text(form, "excess") ? toMinor(text(form, "excess")) : 0;
  const fee = Number(text(form, "fee_percent"));
  const currency = text(form, "currency").toUpperCase();
  const starts = text(form, "starts_on");
  const ends = text(form, "ends_on");
  const claimDays = text(form, "claim_days") ? Number(text(form, "claim_days")) : 90;
  if (!text(form, "name")) return { error: "Give the cover a name." };
  if (!text(form, "provider")) return { error: "Name the provider that gives the guarantee." };
  if (!text(form, "agent") || !text(form, "tool")) {
    return { error: "Choose the agent and name the tool the cover is for." };
  }
  if (!/^[A-Z]{3,8}$/.test(currency)) return { error: "Enter the currency, such as USD." };
  if (perAction === null || perAction <= 0) {
    return { error: "Enter the most paid for one action, such as 500.00." };
  }
  if (term === null || term < perAction) {
    return {
      error: "The limit for the whole term cannot be less than the limit for one action.",
    };
  }
  if (excess === null) return { error: "Enter the excess as a number, or leave it empty." };
  if (!Number.isFinite(fee) || fee < 0 || fee > 100) {
    return { error: "Enter the fee as a percentage between 0 and 100, such as 1.5." };
  }
  if (!DAY.test(starts) || !DAY.test(ends) || ends <= starts) {
    return { error: "Enter the first and the last day, with the last after the first." };
  }
  if (!Number.isInteger(claimDays) || claimDays < 1 || claimDays > 730) {
    return { error: "Days to claim is a whole number from 1 to 730." };
  }
  return run(
    (by) =>
      coverApi.create(
        {
          name: text(form, "name"),
          provider: text(form, "provider"),
          provider_reference: text(form, "provider_reference") || undefined,
          agent: text(form, "agent"),
          tool: text(form, "tool"),
          currency,
          per_action_limit_minor: perAction,
          term_limit_minor: term,
          excess_minor: excess,
          fee_bps: Math.round(fee * 100),
          requires_proven_agent: form.get("requires_proven_agent") === "on",
          requires_gateway: form.get("requires_gateway") === "on",
          claim_days: claimDays,
          starts_at: `${starts}T00:00:00.000Z`,
          // The last day counts whole.
          ends_at: new Date(Date.parse(`${ends}T00:00:00.000Z`) + 86_400_000).toISOString(),
        },
        by,
      ),
    "Saved as a draft. It is not in force until you bring it into force.",
  );
}

export async function activateCover(_prev: CoverState, form: FormData): Promise<CoverState> {
  const cover = text(form, "id");
  if (!UUID.test(cover)) return { error: "That is not a cover." };
  return run((by) => coverApi.activate(cover, text(form, "provider_reference") || undefined, by));
}

export async function endCover(_prev: CoverState, form: FormData): Promise<CoverState> {
  const cover = text(form, "id");
  if (!UUID.test(cover)) return { error: "That is not a cover." };
  return run((by) => coverApi.end(cover, by));
}

export async function openClaim(_prev: CoverState, form: FormData): Promise<CoverState> {
  const loss = text(form, "loss_id");
  if (!UUID.test(loss)) return { error: "Choose the loss the claim is for." };
  return run((by) => coverApi.openClaim(loss, text(form, "note") || undefined, by));
}

// One form for every step of a claim: `step` says which.
export async function stepClaim(_prev: CoverState, form: FormData): Promise<CoverState> {
  const claim = text(form, "id");
  const step = text(form, "step");
  if (!UUID.test(claim)) return { error: "That is not a claim." };
  if (step === "submit") return run((by) => coverApi.submitClaim(claim, by));
  if (step === "withdraw") return run((by) => coverApi.withdrawClaim(claim, by));
  if (step === "accepted" || step === "declined") {
    const reference = text(form, "provider_reference");
    if (!reference) return { error: "Enter the provider's number for the claim." };
    const agreed = step === "accepted" ? toMinor(text(form, "agreed")) : undefined;
    if (agreed === null) return { error: "Enter what the provider agreed to pay, such as 400.00." };
    return run((by) =>
      coverApi.decideClaim(claim, { answer: step, agreedMinor: agreed, reference }, by),
    );
  }
  if (step === "paid") {
    const paid = text(form, "paid") ? toMinor(text(form, "paid")) : undefined;
    if (paid === null) return { error: "Enter what was paid as a number, or leave it empty." };
    return run((by) => coverApi.paidClaim(claim, paid, by));
  }
  return { error: "That is not a step of a claim." };
}
