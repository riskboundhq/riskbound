import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// True when scripts/ee-overlay.mjs copied the Enterprise pages from
// ee/dashboard into this folder. Read once at build time.
const withEe = existsSync(path.join(process.cwd(), "lib", "ee"));

// Sent with every page. The dashboard is never meant to be shown inside
// another site's frame, which is how a click on Approve or the kill switch
// could be hijacked. Pages are per person, so nothing is cached, and the
// address, which can hold an invite token, is not sent to other sites.
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  env: { RISKBOUND_DASHBOARD_EE: withEe ? "1" : "0" },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
