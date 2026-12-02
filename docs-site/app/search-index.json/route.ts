import { loadAllPages } from "@/lib/content";

// The search index, written once at build time as a static JSON file. One
// entry per section of each page. The browser builds the index from it.
export const dynamic = "force-static";

export async function GET() {
  const pages = await loadAllPages();
  return Response.json(pages.flatMap((p) => p.sections));
}
