import Link from "next/link";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <div className="doc-grid">
      <article id="content" className="doc">
        <header className="doc-head">
          <p className="eyebrow">404</p>
          <h1>Page not found</h1>
        </header>
        <div className="prose">
          <p>
            This page does not exist, or it has moved. Try the search, or start from the{" "}
            <Link href="/">introduction</Link>.
          </p>
        </div>
      </article>
    </div>
  );
}
