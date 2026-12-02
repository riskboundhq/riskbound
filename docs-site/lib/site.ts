// One place for the values that change when the site moves.
//
// SITE_URL is the public address of this site. docs.riskbound.ai is a
// placeholder until the domain is bought. Set DOCS_SITE_URL at build time
// to change it: canonical links, Open Graph, the sitemap and robots.txt
// all use it.
export const SITE_URL = (process.env.DOCS_SITE_URL ?? "https://docs.riskbound.ai").replace(
  /\/+$/,
  "",
);

export const SITE_NAME = "Riskbound Docs";

export const SITE_DESCRIPTION =
  "Documentation for Riskbound, the open-source control layer for AI agents: " +
  "policy checks before each action, human approvals, and signed evidence.";

// Links to repository files that are not pages on this site go here.
export const REPO_URL = "https://github.com/riskboundhq/riskbound";
export const REPO_BRANCH = "main";

export const MARKETING_URL = "https://riskbound.ai";

/** The social card, made by app/og.png/route.tsx. */
export const OG_IMAGE = {
  url: "/og.png",
  width: 1200,
  height: 630,
  alt: "Riskbound documentation",
};
