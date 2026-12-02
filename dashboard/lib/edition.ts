// Whether this dashboard was built with the Enterprise pages from
// ee/dashboard (scripts/ee-overlay.mjs copies them in before a build).
// next.config.ts sets the value at build time. The backend decides what
// actually runs: an Enterprise page on a Community backend says so.
export const DASHBOARD_EE = process.env.RISKBOUND_DASHBOARD_EE === "1";
