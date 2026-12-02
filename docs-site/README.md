# Riskbound docs site

The public documentation for Riskbound, planned for `docs.riskbound.ai`.
Next.js 16 (App Router) with a static export: `npm run build` writes plain
HTML, CSS, JS and JSON to `out/`, which any static host can serve.

## Where the pages come from

The site holds almost no text of its own. It reads the Markdown in this
repository at build time, so a change to a guide page or a README shows up
on the next build:

| Section          | Source                                                                          |
| ---------------- | ------------------------------------------------------------------------------- |
| Onboarding guide | `docs/guide/*.md`                                                               |
| Policy library   | `policies/README.md`, `policies/*/README.md`, and each template's `.cedar` file |
| Examples         | `examples/README.md`, `examples/*/README.md`                                    |
| Reference        | `sdk/README.md`, `sdk-python/README.md`, `gateway/README.md`, `cli/README.md`   |
| Architecture     | ADRs 0002, 0003, 0004, 0006, 0007, 0015, 0017 and 0018 in `docs/adr/`           |
| Editions         | `EDITIONS.md`                                                                   |

Only the three landing pages live here, as MDX in `content/`: Introduction,
Install and Concepts. The page list, sidebar order and URLs are in
`lib/nav.ts`. To add a page, add it there.

How a source file becomes a page (`lib/content.ts`):

- The first `#` heading is the page title. The first paragraph is the
  meta description.
- Relative links between source files become links to their pages here. A
  link to a repository file that is not a page goes to GitHub. A link to a
  file that does not exist stops the build.
- Code blocks are highlighted at build time with Shiki, in a brand theme
  (`lib/shiki/`). Cedar has a small grammar of its own there.
- `**(Enterprise)**` in the text becomes an Enterprise badge. Pages marked
  `enterprise: "mixed"` in `lib/nav.ts` get a badge in the header and the
  sidebar.

## Run it

Node 22 or later.

```bash
npm install
npm run dev
```

The dev server is at http://localhost:3220. To try the real build:

```bash
npm run build
npm start
```

`npm start` serves `out/` the way a static host does.

## Check it

```bash
npm run lint && npm run format:check && npm run typecheck && npm run build && npm run check-links
```

`check-links` reads every page in `out/` and fails on an internal link with
no page, or a `#fragment` with no matching heading. CI runs all of these in
the `docs-site` job of `.github/workflows/ci.yml`.

## Search

Search is local. At build time `app/search-index.json/route.ts` writes one
entry per section of every page to `out/search-index.json`. The browser
fetches it the first time search opens and searches it with MiniSearch. No
outside service is involved. Open it with the search box, `⌘K`, `Ctrl+K`
or `/`.

## The address

`docs.riskbound.ai` is a placeholder until the domain is bought. The address
is one value, `SITE_URL` in `lib/site.ts`. Set `DOCS_SITE_URL` at build time
to change it:

```bash
DOCS_SITE_URL=https://docs.example.com npm run build
```

Canonical links, Open Graph tags, `sitemap.xml` and `robots.txt` all use it.
Links to repository files use `REPO_URL` in the same file.

## Deploy

The build reads files outside this folder, so the host must have the whole
repository checked out, not only `docs-site/`.

**Vercel.** Import the repository and set the root directory to
`docs-site`. Vercel detects Next.js and serves the static export. Keep
"Include files outside of the root directory in the Build Step" on (the
default). Set `DOCS_SITE_URL` once the domain is known.

**Any static host** (Cloudflare Pages, Netlify, S3 and CloudFront, nginx):

```bash
cd docs-site && npm ci && npm run build
```

Publish `out/`. Every page is a folder with an `index.html`, and URLs end
with a slash, so no rewrites are needed. Serve `out/404.html` for unknown
paths.

## Look

The brand is the marketing site's: a black background, crimson `#EE1140` and
`#FF4D6D` for accents only, Sora for headings, Geist for text and JetBrains
Mono for code. Dark only. The styles are all in `app/globals.css`.
