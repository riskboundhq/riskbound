import type { NextConfig } from "next";
import path from "node:path";

// A fully static site: `next build` writes plain files to out/, which any
// static host can serve. Every page is a folder with an index.html, so
// links end with a slash and no host rewrites are needed.
const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  // The pages are read from the repository around this folder.
  outputFileTracingRoot: path.join(import.meta.dirname, ".."),
  turbopack: { root: path.join(import.meta.dirname, "..") },
};

export default nextConfig;
