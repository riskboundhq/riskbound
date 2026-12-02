import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  { ignores: ['dist', 'node_modules'] },
  ...tseslint.configs.recommended,
  prettier,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      // stdout carries the MCP protocol. Anything printed there breaks it.
      'no-console': ['error', { allow: ['error'] }],
    },
  },
  { files: ['examples/**/*.ts'], rules: { 'no-console': 'off' } },
);
