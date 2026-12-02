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
