import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, unseal, type Session } from "@/lib/session";

// Sends a visitor without a valid session to the sign-in page before any of
// the console renders. The console shell streams, so a check inside it alone
// would show the dashboard for a moment and then redirect.
//
// This is only the first gate. Every page and action still checks the
// session itself (requireSession), and the backend checks the key.

const PUBLIC_PATHS = ["/login", "/setup", "/invite", "/join", "/forgot"];

function isPublic(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export function proxy(request: NextRequest) {
  if (isPublic(request.nextUrl.pathname)) return NextResponse.next();
  const value = request.cookies.get(SESSION_COOKIE)?.value;
  if (value && unseal<Session>(value)) return NextResponse.next();
  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = {
  // Everything except Next's own files and static assets.
  matcher: ["/((?!_next/|favicon\\.ico|icon\\.png|.*\\.(?:png|jpg|jpeg|svg|webp|ico|txt)$).*)"],
};
