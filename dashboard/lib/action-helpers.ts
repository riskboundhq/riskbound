import "server-only";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { ApiError } from "./api";
import { readSession } from "./session";

// Shared by the Server Actions. A "use server" file may export only async
// functions, so these live here.

export const UNREACHABLE = "Riskbound could not be reached. Try again.";

// The backend's own message when it answered, or that it could not be
// reached.
export const message = (err: unknown) => (err instanceof ApiError ? err.message : UNREACHABLE);

// The signed-in person's name, recorded with each change. Sends anyone
// without a session to sign in.
export async function actor(): Promise<string> {
  const session = await readSession();
  if (!session) redirect("/login");
  return session.actor;
}

// Runs one change. On failure returns the error to show; otherwise reloads
// the page's data and returns nothing.
export async function run(work: () => Promise<unknown>): Promise<{ error?: string }> {
  try {
    await work();
  } catch (err) {
    return { error: message(err) };
  }
  refresh();
  return {};
}
