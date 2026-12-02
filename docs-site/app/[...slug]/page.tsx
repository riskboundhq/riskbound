import { notFound } from "next/navigation";
import DocPage, { docMetadata } from "@/components/DocPage";
import { ALL_PAGES, findPage } from "@/lib/nav";

export const dynamicParams = false;

export function generateStaticParams() {
  return ALL_PAGES.filter((p) => p.slug.length > 0).map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: PageProps<"/[...slug]">) {
  const page = findPage((await params).slug);
  return page ? docMetadata(page) : {};
}

export default async function Page({ params }: PageProps<"/[...slug]">) {
  const page = findPage((await params).slug);
  if (!page) notFound();
  return <DocPage page={page} />;
}
