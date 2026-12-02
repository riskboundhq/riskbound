import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// True when scripts/ee-overlay.mjs copied the Enterprise pages from
// ee/dashboard into this folder. Read once at build time.
const withEe = existsSync(path.join(process.cwd(), "lib", "ee"));

const nextConfig: NextConfig = {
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
