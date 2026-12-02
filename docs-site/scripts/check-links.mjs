// Checks every internal link in the built site (out/). Run after `next build`.
//
// For each HTML page it reads every href and src that stays on this site and
// checks that the target file exists, and that a #fragment names an id on
// the target page. External links are not fetched: the build already turns
// repository paths into GitHub links only for files that exist.
//
//   node scripts/check-links.mjs [out-dir]
//
// Exits 1 and lists the broken links if there are any.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const outDir = path.resolve(process.argv[2] ?? "out");
if (!existsSync(outDir)) {
  console.error(`No build at ${outDir}. Run npm run build first.`);
  process.exit(2);
}

function htmlFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === "_next" ? [] : htmlFiles(full);
    return name.endsWith(".html") ? [full] : [];
  });
}

/** The file a site path is served from, or null. */
function resolve(urlPath) {
  const clean = decodeURIComponent(urlPath).replace(/^\/+/, "");
  const candidates = [
    path.join(outDir, clean),
    path.join(outDir, clean, "index.html"),
    path.join(outDir, `${clean}.html`),
  ];
  return candidates.find((f) => existsSync(f) && statSync(f).isFile()) ?? null;
}

const idCache = new Map();
function idsOf(file) {
  if (!idCache.has(file)) {
    const html = readFileSync(file, "utf8");
    idCache.set(file, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
  }
  return idCache.get(file);
}

const pages = htmlFiles(outDir);
const broken = [];
let checked = 0;

for (const file of pages) {
  const html = readFileSync(file, "utf8");
  const pagePath =
    "/" +
    path
      .relative(outDir, file)
      .replace(/index\.html$/, "")
      .replace(/\\/g, "/");
  for (const [, attr, raw] of html.matchAll(/\s(href|src)="([^"]*)"/g)) {
    const value = raw.replace(/&amp;/g, "&");
    if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//")) continue;
    if (value.startsWith("/_next/")) continue;
    checked++;
    const hashAt = value.indexOf("#");
    const target = hashAt === -1 ? value : value.slice(0, hashAt);
    const fragment = hashAt === -1 ? "" : value.slice(hashAt + 1);
    const absolute = target === "" ? pagePath : new URL(target, `https://site${pagePath}`).pathname;
    const resolved = resolve(absolute.split("?")[0]);
    if (!resolved) {
      broken.push(`${pagePath}: ${attr}="${value}" (no file for ${absolute})`);
      continue;
    }
    if (attr === "href" && !absolute.endsWith("/") && resolved.endsWith("index.html")) {
      broken.push(`${pagePath}: href="${value}" (add a trailing slash)`);
    }
    if (
      fragment &&
      resolved.endsWith(".html") &&
      !idsOf(resolved).has(decodeURIComponent(fragment))
    ) {
      broken.push(`${pagePath}: href="${value}" (no id "${fragment}" on ${absolute})`);
    }
  }
}

if (broken.length) {
  console.error(`${broken.length} broken link(s):\n` + broken.map((b) => `  ${b}`).join("\n"));
  process.exit(1);
}
console.log(`Checked ${checked} internal links on ${pages.length} pages. All resolve.`);
