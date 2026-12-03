"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { WELCOME_COOKIE } from "./cookie";

// The person has stored the key: forget it and open the dashboard.
export async function finishWelcome(): Promise<void> {
  (await cookies()).delete({ name: WELCOME_COOKIE, path: "/welcome" });
  redirect("/");
}
