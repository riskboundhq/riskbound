import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { serverEnv } from "./env";
import { toRole, type Role } from "./roles";

// The credential lives in an encrypted, httpOnly cookie. Browser code cannot
// read it, and without DASHBOARD_SESSION_SECRET nobody can decrypt it.

export const SESSION_COOKIE = "rb_session";
const MAX_AGE_SECONDS = 12 * 60 * 60;

export interface Session {
  // An admin key, or the session token of a person: signed in with SSO
  // (Enterprise) or with a passkey.
  apiKey: string;
  // Who is signed in. With SSO it comes from the identity provider and the
  // backend records the person whatever the dashboard sends.
  actor: string;
  kind: "key" | "sso" | "passkey";
  // What the person may do. Always "admin" for a key. For a person it comes
  // from the backend when they sign in, and stays for the whole session.
  // It decides what the dashboard shows: the backend checks every call.
  role: Role;
  expiresAt: number;
}

function key(): Buffer {
  return createHash("sha256").update(serverEnv().secret).digest();
}

// Encrypts a value for a cookie. Exported for the Enterprise SSO code copied
// in from ee/dashboard, which keeps a sign-in in progress the same way.
export function seal(value: object): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function unseal<T extends { expiresAt: number }>(value: string): T | null {
  try {
    const raw = Buffer.from(value, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const json = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
    const parsed = JSON.parse(json.toString("utf8")) as T;
    return parsed.expiresAt > Date.now() ? parsed : null;
  } catch {
    return null;
  }
}

export async function readSession(): Promise<Session | null> {
  // A session belongs to one request, and checking its expiry reads the
  // clock. This keeps it out of any prerender.
  await connection();
  const value = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = value ? unseal<Session>(value) : null;
  if (!session) return null;
  // Sessions from before SSO have no kind: they hold an admin key. Sessions
  // from before roles have no role: they are admins. A key is always one.
  const kind = session.kind ?? "key";
  return { ...session, kind, role: kind === "key" ? "admin" : toRole(session.role) };
}

export async function writeSession(
  apiKey: string,
  actor: string,
  kind: Session["kind"],
  expiresAt = Date.now() + MAX_AGE_SECONDS * 1000,
  role: Role = "admin",
): Promise<void> {
  const session: Session = {
    apiKey,
    actor,
    kind,
    role: kind === "key" ? "admin" : role,
    expiresAt,
  };
  (await cookies()).set(SESSION_COOKIE, seal(session), {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: Math.max(1, Math.floor((expiresAt - Date.now()) / 1000)),
  });
}

export async function clearSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}
