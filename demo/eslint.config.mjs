import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  { ignores: ['node_modules'] },
  ...tseslint.configs.recommended,
  prettier,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    // The tool server speaks MCP on stdout. Anything printed there breaks it.
    files: ['src/tool-server.ts'],
    rules: { 'no-console': ['error', { allow: ['error'] }] },
  },
);
