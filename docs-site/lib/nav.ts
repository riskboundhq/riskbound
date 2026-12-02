// The site map. Every page is listed here once, in sidebar order.
//
// Most pages are Markdown files from the repository, read at build time, so
// the site never holds a second copy of them. A few short landing pages live
// in content/ as MDX. The Architecture index is built from the ADRs it lists.

type PageSource =
  | { kind: "repo"; path: string } // a Markdown file, relative to the repo root
  | { kind: "local"; path: string } // an MDX file, relative to docs-site/
  | { kind: "architecture-index" };

/**
 * "mixed" marks a page that describes some Enterprise features next to
 * Community ones. The page header shows a badge, and so does the sidebar.
 */
export type EnterpriseMark = "mixed";

export interface NavPage {
  /** Path segments. [] is the home page. */
  slug: string[];
  /** Short label for the sidebar. */
  label: string;
  /** Page title. Defaults to the first heading of the source. */
  title?: string;
  source: PageSource;
  enterprise?: EnterpriseMark;
  /** Show the template's .cedar file under the README (policy pages). */
  cedar?: string;
}

export interface NavSection {
  title: string;
  pages: NavPage[];
}

const guide = (file: string, slug: string, label: string, extra: Partial<NavPage> = {}) => ({
  slug: ["guide", slug],
  label,
  source: { kind: "repo", path: `docs/guide/${file}` } as const,
  ...extra,
});

const policy = (name: string, label: string): NavPage => ({
  slug: ["policies", name],
  label,
  source: { kind: "repo", path: `policies/${name}/README.md` },
  cedar: `policies/${name}/${name}.cedar`,
});

const example = (name: string, label: string): NavPage => ({
  slug: ["examples", name],
  label,
  source: { kind: "repo", path: `examples/${name}/README.md` },
});

/** The curated ADRs: the decisions a reader needs to trust the design. */
export const ARCHITECTURE_ADRS: { file: string; label: string; enterprise?: EnterpriseMark }[] = [
  { file: "0002-four-outcomes-from-three-cedar-actions.md", label: "Four outcomes" },
  { file: "0003-fail-closed-by-default.md", label: "Fail closed" },
  { file: "0004-append-only-hash-chained-event-log.md", label: "Hash-chained event log" },
  { file: "0006-the-gateway-is-an-mcp-proxy.md", label: "The gateway is an MCP proxy" },
  { file: "0007-signed-evidence.md", label: "Signed evidence", enterprise: "mixed" },
  { file: "0015-row-level-security.md", label: "Row-level security" },
  { file: "0017-self-host-mode-and-key-routes.md", label: "Self-host mode and keys" },
  { file: "0018-open-core-editions.md", label: "Open-core editions" },
];

/** "0002-four-outcomes.md" -> "four-outcomes" */
export const adrSlug = (file: string) => file.replace(/^\d+-/, "").replace(/\.md$/, "");

export const NAV: NavSection[] = [
  {
    title: "Get started",
    pages: [
      {
        slug: [],
        label: "Introduction",
        source: { kind: "local", path: "content/introduction.mdx" },
      },
      {
        slug: ["install"],
        label: "Install",
        source: { kind: "local", path: "content/install.mdx" },
      },
      {
        slug: ["concepts"],
        label: "Concepts",
        source: { kind: "local", path: "content/concepts.mdx" },
      },
    ],
  },
  {
    title: "Onboarding guide",
    pages: [
      {
        slug: ["guide"],
        label: "About this guide",
        source: { kind: "repo", path: "docs/guide/README.md" },
      },
      guide("01-overview.md", "overview", "1. Overview"),
      guide("02-before-you-start.md", "before-you-start", "2. Before you start"),
      guide("03-quickstart-sdk.md", "quickstart-sdk", "3. Quickstart: SDK"),
      guide("04-quickstart-gateway.md", "quickstart-gateway", "4. Quickstart: gateway"),
      guide("05-approvals.md", "approvals", "5. Approvals", { enterprise: "mixed" }),
      guide("06-evidence.md", "evidence", "6. Evidence", { enterprise: "mixed" }),
      guide("07-production.md", "production", "7. Going to production"),
      guide("08-glossary-faq.md", "glossary-faq", "8. Glossary and FAQ"),
    ],
  },
  {
    title: "Policy library",
    pages: [
      {
        slug: ["policies"],
        label: "Policy templates",
        source: { kind: "repo", path: "policies/README.md" },
      },
      policy("refunds", "Refunds"),
      policy("payments", "Payments"),
      policy("data-export", "Data export"),
      policy("records", "Records"),
      policy("email", "Email"),
      policy("access", "Access"),
      policy("cloud-spend", "Cloud spend"),
      policy("code-execution", "Code execution"),
    ],
  },
  {
    title: "Examples",
    pages: [
      {
        slug: ["examples"],
        label: "All examples",
        source: { kind: "repo", path: "examples/README.md" },
      },
      example("typescript-sdk", "TypeScript SDK"),
      example("python-sdk", "Python SDK"),
      example("mcp-gateway", "MCP gateway"),
      example("openai-agents", "OpenAI Agents SDK"),
      example("langgraph", "LangGraph"),
    ],
  },
  {
    title: "Reference",
    pages: [
      {
        slug: ["reference", "sdk"],
        label: "TypeScript SDK",
        source: { kind: "repo", path: "sdk/README.md" },
      },
      {
        slug: ["reference", "python-sdk"],
        label: "Python SDK",
        source: { kind: "repo", path: "sdk-python/README.md" },
      },
      {
        slug: ["reference", "gateway"],
        label: "MCP gateway",
        source: { kind: "repo", path: "gateway/README.md" },
      },
      {
        slug: ["reference", "cli"],
        label: "CLI",
        title: "The riskbound command",
        source: { kind: "repo", path: "cli/README.md" },
      },
    ],
  },
  {
    title: "Architecture",
    pages: [
      {
        slug: ["architecture"],
        label: "Design decisions",
        title: "Architecture decisions",
        source: { kind: "architecture-index" },
      },
      ...ARCHITECTURE_ADRS.map((adr): NavPage => ({
        slug: ["architecture", adrSlug(adr.file)],
        label: adr.label,
        source: { kind: "repo", path: `docs/adr/${adr.file}` },
        enterprise: adr.enterprise,
      })),
    ],
  },
  {
    title: "Editions",
    pages: [
      {
        slug: ["editions"],
        label: "Community and Enterprise",
        source: { kind: "repo", path: "EDITIONS.md" },
      },
    ],
  },
];

/** A page, with the title of the sidebar section it sits in. */
export type SitePage = NavPage & { section: string };

export const ALL_PAGES: SitePage[] = NAV.flatMap((s) =>
  s.pages.map((p) => ({ ...p, section: s.title })),
);

/** The URL of a page. Always ends with a slash (trailingSlash in next.config). */
export const pageUrl = (slug: string[]) => (slug.length ? `/${slug.join("/")}/` : "/");

export const findPage = (slug: string[]) =>
  ALL_PAGES.find((p) => p.slug.join("/") === slug.join("/"));

/**
 * Repository paths that are pages on this site, mapped to their URL. A
 * README.md is also reachable by its folder ("policies/refunds/").
 */
export const REPO_PATH_TO_URL: Map<string, string> = (() => {
  const map = new Map<string, string>();
  for (const page of ALL_PAGES) {
    if (page.source.kind !== "repo") continue;
    const url = pageUrl(page.slug);
    map.set(page.source.path, url);
    if (page.source.path.endsWith("/README.md")) {
      map.set(page.source.path.slice(0, -"/README.md".length), url);
    } else if (page.source.path === "README.md") {
      map.set("", url);
    }
  }
  return map;
})();
