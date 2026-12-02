// Copies the Enterprise dashboard pages from ../ee/dashboard into this
// folder, or removes the copies when ee/ is gone. Runs before dev, build,
// lint and typecheck (see package.json). See docs/adr/0018.
//
// Next.js finds pages only under app/, so Enterprise pages cannot stay in
// ee/ at build time. They are copied in, at the same paths, into places
// git ignores: route groups named (ee) under app/, and lib/ee/ and
// components/ee/. Community files never import them, so the dashboard
// builds the same with ee/ deleted, just without those pages.
//
// Set RISKBOUND_DASHBOARD_EE=0 to build without them even when ee/ is here.
//
//   node scripts/ee-overlay.mjs

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const source = path.resolve(root, "..", "ee", "dashboard");
const manifestFile = path.join(root, ".ee-overlay.json");

// Only these places may receive a copy. Each is in .gitignore.
const ALLOWED = [/^app\/(.+\/)?\(ee\)\//, /^lib\/ee\//, /^components\/ee\//];

function walk(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full, base));
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}

function removeEmptyParents(file) {
  for (let dir = path.dirname(file); dir.startsWith(root + path.sep); dir = path.dirname(dir)) {
    if (!existsSync(dir) || readdirSync(dir).length > 0) return;
    rmSync(dir, { recursive: true });
  }
}

// 1. Remove the copies made last time, so a deleted ee/ file goes too.
const previous = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : [];
for (const rel of previous) {
  const file = path.join(root, rel);
  rmSync(file, { force: true });
  removeEmptyParents(file);
}
rmSync(manifestFile, { force: true });

if (!existsSync(source) || process.env.RISKBOUND_DASHBOARD_EE === "0") {
  console.log("ee-overlay: Community dashboard (no Enterprise pages).");
  process.exit(0);
}

// 2. Copy, refusing anything outside the allowed places or over a file
// that is not a copy.
const copied = [];
for (const rel of walk(source)) {
  if (!ALLOWED.some((re) => re.test(rel))) {
    console.error(`ee-overlay: ${rel} is not under an (ee) route group, lib/ee or components/ee.`);
    process.exit(1);
  }
  const target = path.join(root, rel);
  if (existsSync(target)) {
    console.error(`ee-overlay: ${rel} would overwrite a Community file.`);
    process.exit(1);
  }
  mkdirSync(path.dirname(target), { recursive: true });
  copyFileSync(path.join(source, rel), target);
  copied.push(rel);
}
writeFileSync(manifestFile, JSON.stringify(copied, null, 2) + "\n");
console.log(`ee-overlay: copied ${copied.length} Enterprise files from ee/dashboard.`);
