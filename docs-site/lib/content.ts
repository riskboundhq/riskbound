import "server-only";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { compile, run } from "@mdx-js/mdx";
import * as runtime from "react/jsx-runtime";
import remarkGfm from "remark-gfm";
import rehypeSlug from "rehype-slug";
import rehypeShikiFromHighlighter from "@shikijs/rehype/core";
import {
  createHighlighter,
  type HighlighterGeneric,
  type LanguageInput,
  type ShikiTransformer,
} from "shiki";
import { visit } from "unist-util-visit";
import { toString as mdastToString } from "mdast-util-to-string";
import { toString as hastToString } from "hast-util-to-string";
import type { Root as MdastRoot, Heading, Paragraph } from "mdast";
import type { Root as HastRoot, Element, ElementContent } from "hast";
import type { MDXContent } from "mdx/types";
import cedarGrammar from "./shiki/cedar.json";
import { riskboundTheme } from "./shiki/theme";
import { REPO_BRANCH, REPO_URL } from "./site";
import {
  adrSlug,
  ALL_PAGES,
  ARCHITECTURE_ADRS,
  pageUrl,
  REPO_PATH_TO_URL,
  type NavPage,
  type SitePage,
} from "./nav";

/** The repository root. `next build` runs in docs-site/. */
const REPO_ROOT = path.resolve(process.cwd(), "..");
const SITE_ROOT = process.cwd();

export interface TocItem {
  depth: 2 | 3;
  id: string;
  text: string;
}

export interface SearchSection {
  /** URL with the heading anchor, if any. */
  url: string;
  page: string;
  heading: string;
  text: string;
}

export interface LoadedPage {
  page: SitePage;
  url: string;
  title: string;
  description: string;
  toc: TocItem[];
  sections: SearchSection[];
  Content: MDXContent;
  /** The file the page is read from, for the "View source" link. */
  sourceUrl: string | null;
}

// ---------------------------------------------------------------------------
// Syntax highlighting. One highlighter for the whole build.

let highlighter: Promise<HighlighterGeneric<string, string>> | undefined;
function getHighlighter() {
  highlighter ??= createHighlighter({
    themes: [riskboundTheme],
    langs: [
      "bash",
      "shellscript",
      "ts",
      "tsx",
      "js",
      "json",
      "jsonc",
      "python",
      "yaml",
      "toml",
      "diff",
      "dotenv",
      "sql",
      "http",
      cedarGrammar as unknown as LanguageInput,
    ],
  }) as Promise<HighlighterGeneric<string, string>>;
  return highlighter;
}

// ---------------------------------------------------------------------------
// Links. Source files link to each other by relative path, as they must to
// work on GitHub. Here each link becomes the URL of its page on this site,
// or a GitHub link for a repository file that is not a page. A link to a
// file that does not exist stops the build.

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function rewriteRepoLink(sourcePath: string, href: string): string {
  if (SCHEME.test(href) || href.startsWith("#") || href.startsWith("//")) return href;
  const hashAt = href.indexOf("#");
  const rawPath = hashAt === -1 ? href : href.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : href.slice(hashAt);
  const resolved = href.startsWith("/")
    ? path.posix.normalize(rawPath.slice(1))
    : path.posix.normalize(path.posix.join(path.posix.dirname(sourcePath), rawPath));
  const target = resolved.replace(/\/+$/, "").replace(/^\.$/, "");
  if (target.startsWith("..")) {
    throw new Error(`${sourcePath}: link "${href}" points outside the repository`);
  }
  const page = REPO_PATH_TO_URL.get(target);
  if (page) return page + hash;
  const onDisk = path.join(REPO_ROOT, target);
  if (!existsSync(onDisk)) {
    throw new Error(`${sourcePath}: link "${href}" points to "${target}", which does not exist`);
  }
  const kind = statSync(onDisk).isDirectory() ? "tree" : "blob";
  return `${REPO_URL}/${kind}/${REPO_BRANCH}/${target}${hash}`;
}

function remarkRepoLinks(sourcePath: string) {
  return () => (tree: MdastRoot) => {
    visit(tree, (node) => {
      if (node.type === "link" || node.type === "definition") {
        node.url = rewriteRepoLink(sourcePath, node.url);
      }
    });
  };
}

// ---------------------------------------------------------------------------
// Title and description. The first heading is the page title; the page
// shows it in its own header, so it is taken out of the body.

function remarkTitle(out: { title?: string; description?: string }) {
  return () => (tree: MdastRoot) => {
    const first = tree.children.findIndex((n) => n.type === "heading");
    if (first !== -1 && (tree.children[first] as Heading).depth === 1) {
      out.title = mdastToString(tree.children[first]);
      tree.children.splice(first, 1);
    }
    const para = tree.children.find((n): n is Paragraph => n.type === "paragraph");
    if (para) out.description = mdastToString(para).replace(/\s+/g, " ").trim();
  };
}

// ---------------------------------------------------------------------------
// "(Enterprise)" in bold, as the guide marks Enterprise features, becomes a
// badge.

function rehypeEnterpriseBadge() {
  return (tree: HastRoot) => {
    visit(tree, "element", (node: Element) => {
      if (node.tagName !== "strong") return;
      const text = hastToString(node).trim();
      if (!/^\(?Enterprise\)?[.:]?$/.test(text)) return;
      node.tagName = "span";
      node.properties = { className: ["badge-ee"], title: "An Enterprise feature" };
      node.children = [{ type: "text", value: "Enterprise" }];
    });
  };
}

// ---------------------------------------------------------------------------
// Table of contents and search sections, from the finished HTML tree so the
// anchors are exactly the ids rehype-slug gave the headings.

function rehypeCollect(out: {
  toc: TocItem[];
  chunks: { id: string; heading: string; parts: string[] }[];
}) {
  return () => (tree: HastRoot) => {
    let current = { id: "", heading: "", parts: [] as string[] };
    out.chunks.push(current);
    for (const node of tree.children) {
      if (node.type !== "element") continue;
      const level = /^h([2-3])$/.exec(node.tagName)?.[1];
      if (level) {
        const id = String(node.properties?.id ?? "");
        const text = hastToString(node).trim();
        out.toc.push({ depth: Number(level) as 2 | 3, id, text });
        current = { id, heading: text, parts: [] };
        out.chunks.push(current);
      } else {
        current.parts.push(plainText(node));
      }
    }
  };
}

/** Text of a node, with a space between block parts such as table cells. */
function plainText(node: ElementContent): string {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return "";
  if (node.tagName === "pre") return hastToString(node) + " ";
  const inner = node.children.map(plainText).join("");
  return BLOCK_TAGS.has(node.tagName) ? inner + " " : inner;
}

const BLOCK_TAGS = new Set(["p", "li", "td", "th", "tr", "div", "blockquote", "h4", "h5", "h6"]);

// ---------------------------------------------------------------------------

function readSource(page: NavPage): {
  text: string;
  format: "md" | "mdx";
  repoPath: string | null;
} {
  const src = page.source;
  if (src.kind === "repo") {
    let text = readFileSync(path.join(REPO_ROOT, src.path), "utf8");
    if (page.cedar) {
      const cedar = readFileSync(path.join(REPO_ROOT, page.cedar), "utf8").trimEnd();
      const file = path.posix.basename(page.cedar);
      text +=
        `\n\n## The policy\n\n` +
        `This is [\`${file}\`](${file}) as it is in the repository.\n\n` +
        "```cedar\n" +
        cedar +
        "\n```\n";
    }
    return { text, format: "md", repoPath: src.path };
  }
  if (src.kind === "local") {
    return {
      text: readFileSync(path.join(SITE_ROOT, src.path), "utf8"),
      format: "mdx",
      repoPath: null,
    };
  }
  return { text: architectureIndex(), format: "md", repoPath: null };
}

/** The Architecture landing page, built from each ADR's title and opening. */
function architectureIndex(): string {
  const rows = ARCHITECTURE_ADRS.map((adr) => {
    const text = readFileSync(path.join(REPO_ROOT, "docs/adr", adr.file), "utf8");
    const title = /^#\s+(.+)$/m.exec(text)?.[1] ?? adr.label;
    const [, number, name] = /^ADR (\d+):\s*(.+)$/.exec(title) ?? [null, "", title];
    return `| ${number} | [${name}](/architecture/${adrSlug(adr.file)}/) |`;
  });
  return [
    "# Architecture decisions",
    "",
    "Riskbound records each design decision as an ADR: the context, the decision, and what follows from it. " +
      "These are the ones that explain how Riskbound keeps an agent in check and why you can trust its record.",
    "",
    "| ADR | Decision |",
    "|---|---|",
    ...rows,
    "",
    `The full set is in [\`docs/adr\`](${REPO_URL}/tree/${REPO_BRANCH}/docs/adr), with the architecture overview in ` +
      `[\`docs/architecture.md\`](${REPO_URL}/blob/${REPO_BRANCH}/docs/architecture.md).`,
    "",
  ].join("\n");
}

/** Puts the code block's language on the <pre>, for its label. */
const languageLabel: ShikiTransformer = {
  pre(node) {
    node.properties["data-language"] = this.options.lang;
  },
};

const cache = new Map<string, Promise<LoadedPage>>();

export function loadPage(page: SitePage): Promise<LoadedPage> {
  const key = page.slug.join("/");
  let loaded = cache.get(key);
  if (!loaded) {
    loaded = build(page);
    cache.set(key, loaded);
  }
  return loaded;
}

async function build(page: SitePage): Promise<LoadedPage> {
  const url = pageUrl(page.slug);
  const { text, format, repoPath } = readSource(page);
  const meta: { title?: string; description?: string } = {};
  const collected = {
    toc: [] as TocItem[],
    chunks: [] as { id: string; heading: string; parts: string[] }[],
  };

  const remarkPlugins = [remarkGfm, remarkTitle(meta)];
  if (repoPath) remarkPlugins.push(remarkRepoLinks(repoPath));

  const code = await compile(
    { value: text, path: repoPath ?? page.source.kind },
    {
      format,
      outputFormat: "function-body",
      development: false,
      remarkPlugins,
      rehypePlugins: [
        rehypeSlug,
        [
          rehypeShikiFromHighlighter,
          await getHighlighter(),
          {
            theme: "riskbound",
            defaultLanguage: "text",
            fallbackLanguage: "text",
            transformers: [languageLabel],
          },
        ],
        rehypeEnterpriseBadge,
        rehypeCollect(collected),
      ],
    },
  );
  const { default: Content } = await run(code, { ...runtime, baseUrl: import.meta.url });

  const title = page.title ?? meta.title ?? page.label;
  const description = truncate(meta.description ?? "", 158);
  const sections: SearchSection[] = collected.chunks
    .map((c) => ({
      url: c.id ? `${url}#${c.id}` : url,
      page: title,
      heading: c.heading,
      text: c.parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 4000),
    }))
    .filter((s) => s.heading || s.text);

  return {
    page,
    url,
    title,
    description,
    toc: collected.toc,
    sections,
    Content,
    sourceUrl: repoPath
      ? `${REPO_URL}/blob/${REPO_BRANCH}/${repoPath}`
      : page.source.kind === "local"
        ? `${REPO_URL}/blob/${REPO_BRANCH}/docs-site/${page.source.path}`
        : null,
  };
}

function truncate(s: string, max: number) {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  return cut.slice(0, cut.lastIndexOf(" ")).replace(/[,.;:]$/, "") + "…";
}

export const loadAllPages = () => Promise.all(ALL_PAGES.map(loadPage));
