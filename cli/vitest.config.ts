import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The build loads .yml and .cedar files as text (build.mjs). Do the same in tests.
  plugins: [
    {
      name: 'yml-as-text',
      enforce: 'pre',
      load(id) {
        if (!id.endsWith('.yml') && !id.endsWith('.cedar')) return null;
        return `export default ${JSON.stringify(readFileSync(id, 'utf8'))};`;
      },
    },
  ],
  define: { __RISKBOUND_CLI_VERSION__: JSON.stringify('0.0.0-test') },
  test: { include: ['test/**/*.spec.ts'] },
});
