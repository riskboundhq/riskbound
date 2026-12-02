import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import type { MDXComponents } from "mdx/types";
import CopyButton from "./CopyButton";

function A({ href = "", children, ...rest }: ComponentProps<"a">) {
  if (href.startsWith("/")) {
    return (
      <Link href={href} {...rest}>
        {children}
      </Link>
    );
  }
  if (href.startsWith("#")) {
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    );
  }
  return (
    <a href={href} rel="noreferrer" className="external" {...rest}>
      {children}
    </a>
  );
}

/** A code block with its language and a copy button. */
function Pre(props: ComponentProps<"pre"> & { "data-language"?: string }) {
  const lang = props["data-language"];
  const label = lang && lang !== "text" ? lang : null;
  return (
    <div className="code-block">
      <div className="code-bar">
        <span className="code-lang">{label}</span>
        <CopyButton />
      </div>
      <pre {...props} />
    </div>
  );
}

function Table(props: ComponentProps<"table">) {
  return (
    <div className="table-wrap" tabIndex={0} role="region" aria-label="Table">
      <table {...props} />
    </div>
  );
}

function heading(Tag: "h2" | "h3") {
  return function Heading({ id, children, ...rest }: ComponentProps<"h2">) {
    return (
      <Tag id={id} {...rest}>
        {children}
        {id ? (
          <a className="anchor" href={`#${id}`} aria-label="Link to this section">
            #
          </a>
        ) : null}
      </Tag>
    );
  };
}

function Cards({ children }: { children: ReactNode }) {
  return <div className="cards">{children}</div>;
}

function Card({ title, href, children }: { title: string; href: string; children: ReactNode }) {
  return (
    <Link href={href} className="card">
      <span className="card-title">
        {title}
        <span aria-hidden="true" className="card-arrow">
          →
        </span>
      </span>
      <span className="card-body">{children}</span>
    </Link>
  );
}

export const mdxComponents: MDXComponents = {
  a: A,
  pre: Pre,
  table: Table,
  h2: heading("h2"),
  h3: heading("h3"),
  Cards,
  Card,
};
