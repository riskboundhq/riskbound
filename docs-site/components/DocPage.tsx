import Link from "next/link";
import type { Metadata } from "next";
import { loadPage } from "@/lib/content";
import { ALL_PAGES, pageUrl, type SitePage } from "@/lib/nav";
import { OG_IMAGE, SITE_NAME, SITE_URL } from "@/lib/site";
import { mdxComponents } from "./mdx";
import Toc from "./Toc";

export async function docMetadata(page: SitePage): Promise<Metadata> {
  const doc = await loadPage(page);
  const isHome = page.slug.length === 0;
  return {
    title: isHome ? { absolute: "Riskbound documentation" } : doc.title,
    description: doc.description,
    alternates: { canonical: doc.url },
    openGraph: {
      type: isHome ? "website" : "article",
      url: doc.url,
      siteName: SITE_NAME,
      title: isHome ? "Riskbound documentation" : doc.title,
      description: doc.description,
      images: [OG_IMAGE],
    },
    twitter: {
      card: "summary_large_image",
      title: doc.title,
      description: doc.description,
      images: [OG_IMAGE.url],
    },
  };
}

export default async function DocPage({ page }: { page: SitePage }) {
  const doc = await loadPage(page);
  const { Content } = doc;
  const at = ALL_PAGES.findIndex((p) => p.slug.join("/") === page.slug.join("/"));
  const prev = ALL_PAGES[at - 1];
  const next = ALL_PAGES[at + 1];

  const breadcrumbs = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Docs", item: `${SITE_URL}/` },
      ...(page.slug.length
        ? [{ "@type": "ListItem", position: 2, name: doc.title, item: `${SITE_URL}${doc.url}` }]
        : []),
    ],
  };

  return (
    <div className="doc-grid">
      <article id="content" className="doc">
        <header className="doc-head">
          <p className="eyebrow">{page.section}</p>
          <h1>{doc.title}</h1>
          {page.enterprise ? (
            <p className="doc-ee">
              <span className="badge-ee">Enterprise</span>
              <span>Some features on this page are in the Enterprise edition.</span>
            </p>
          ) : null}
        </header>
        <div className="prose">
          <Content components={mdxComponents} />
        </div>
        <footer className="doc-foot">
          {doc.sourceUrl ? (
            <p className="doc-source">
              <a href={doc.sourceUrl} rel="noreferrer">
                View the source of this page on GitHub
              </a>
            </p>
          ) : null}
          <nav className="pager" aria-label="Previous and next page">
            {prev ? (
              <Link href={pageUrl(prev.slug)} className="pager-link">
                <span className="pager-dir">Previous</span>
                <span className="pager-title">{prev.label}</span>
              </Link>
            ) : (
              <span />
            )}
            {next ? (
              <Link href={pageUrl(next.slug)} className="pager-link is-next">
                <span className="pager-dir">Next</span>
                <span className="pager-title">{next.label}</span>
              </Link>
            ) : null}
          </nav>
        </footer>
      </article>
      <aside className="doc-aside">
        <Toc items={doc.toc} />
      </aside>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbs).replace(/</g, "\\u003c") }}
      />
    </div>
  );
}
