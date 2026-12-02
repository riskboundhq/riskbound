// Serves the built site (out/) on http://localhost:3220, the way a static
// host would: /path/ serves /path/index.html, and unknown paths get 404.html.
// For trying the build locally. It has no dependencies.
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "..", "out");
const port = Number(process.env.PORT ?? 3220);
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  let file = path.join(root, urlPath);
  if (!file.startsWith(root)) file = root;
  if (existsSync(file) && statSync(file).isDirectory()) file = path.join(file, "index.html");
  let status = 200;
  if (!existsSync(file)) {
    status = 404;
    file = path.join(root, "404.html");
  }
  res.writeHead(status, {
    "content-type": types[path.extname(file)] ?? "application/octet-stream",
  });
  res.end(readFileSync(file));
}).listen(port, () => console.log(`Serving ${root} on http://localhost:${port}`));
