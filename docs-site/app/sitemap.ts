import type { MetadataRoute } from "next";
import { ALL_PAGES, pageUrl } from "@/lib/nav";
import { SITE_URL } from "@/lib/site";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  return ALL_PAGES.map((p) => ({
    url: `${SITE_URL}${pageUrl(p.slug)}`,
    changeFrequency: "weekly",
    priority: p.slug.length === 0 ? 1 : p.slug.length === 1 ? 0.8 : 0.6,
  }));
}
