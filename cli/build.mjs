// Bundles the CLI into one file, dist/riskbound.mjs, with no runtime
// dependencies. The compose file (deploy/local/docker-compose.yml) and the
// evidence verifier (scripts/verify-evidence.ts) and the coding-agent policy
// (policies/coding-agents) are built in, so the npm
// package and the standalone binaries need nothing from the repository.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/riskbound.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  loader: { '.yml': 'text', '.cedar': 'text' },
  define: { __RISKBOUND_CLI_VERSION__: JSON.stringify(version) },
  banner: { js: '#!/usr/bin/env node' },
  legalComments: 'none',
});
console.log(`Built dist/riskbound.mjs (riskbound ${version})`);
