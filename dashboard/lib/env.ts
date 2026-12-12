import "server-only";

// Read on the server only. None of these values ever reaches the browser.
export function serverEnv() {
  const apiUrl = process.env.RISKBOUND_API_URL;
  const secret = process.env.DASHBOARD_SESSION_SECRET;
  if (!apiUrl) throw new Error("RISKBOUND_API_URL is not set");
  if (!secret || secret.length < 32) {
    throw new Error("DASHBOARD_SESSION_SECRET must be set, 32 characters or more");
  }
  return { apiUrl: apiUrl.replace(/\/+$/, ""), secret };
}

// Where a published attack test can be read by someone outside, when this
// install has such a page: RISKBOUND_VERIFIED_URL, with the report's id
// added to it. Without it there is only the API's own answer.
export function verifiedUrl(id: string): string | null {
  const base = process.env.RISKBOUND_VERIFIED_URL?.trim().replace(/\/+$/, "");
  if (base) return `${base}/${id}`;
  const apiBase = publicApiUrl();
  return apiBase ? `${apiBase}/v1/verified/${id}` : null;
}

// The badge for a published attack test: an image at the report's own
// address, drawn from the report as it stands. Only an install with a
// report page (RISKBOUND_VERIFIED_URL) has one. The API alone has none.
export function badgeUrl(id: string): string | null {
  const base = process.env.RISKBOUND_VERIFIED_URL?.trim().replace(/\/+$/, "");
  return base ? `${base}/${id}/badge.svg` : null;
}

// Where a certificate can be read by someone outside (ADR 0049):
// RISKBOUND_CERTIFIED_URL, with the certificate's id added to it. Without
// it there is only the API's own answer, and no badge.
export function certifiedUrl(id: string): string | null {
  const base = process.env.RISKBOUND_CERTIFIED_URL?.trim().replace(/\/+$/, "");
  if (base) return `${base}/${id}`;
  const apiBase = publicApiUrl();
  return apiBase ? `${apiBase}/v1/certified/${id}` : null;
}

export function certifiedBadgeUrl(id: string): string | null {
  const base = process.env.RISKBOUND_CERTIFIED_URL?.trim().replace(/\/+$/, "");
  return base ? `${base}/${id}/badge.svg` : null;
}

// Where published requirements can be read by someone outside (ADR 0045):
// RISKBOUND_REQUIRED_URL, with the id added to it. Without it there is only
// the API's own answer.
export function requiredUrl(id: string): string | null {
  const base = process.env.RISKBOUND_REQUIRED_URL?.trim().replace(/\/+$/, "");
  if (base) return `${base}/${id}`;
  const apiBase = publicApiUrl();
  return apiBase ? `${apiBase}/v1/required/${id}` : null;
}

// The address agent code uses to reach the API, for the first-run steps.
// RISKBOUND_PUBLIC_API_URL says it outright. Without it, RISKBOUND_API_URL
// is used when it looks like an address the outside can reach. In a compose
// stack that address is a service name such as http://api:8000, which means
// nothing outside it, so then there is none to show.
export function publicApiUrl(): string | null {
  const stated = process.env.RISKBOUND_PUBLIC_API_URL?.trim().replace(/\/+$/, "");
  if (stated) return stated;
  const internal = process.env.RISKBOUND_API_URL?.trim().replace(/\/+$/, "");
  if (!internal) return null;
  try {
    const host = new URL(internal).hostname;
    return host.includes(".") || host === "localhost" ? internal : null;
  } catch {
    return null;
  }
}
