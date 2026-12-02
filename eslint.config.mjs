import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  // sdk/, gateway/ and dashboard/ are their own packages with their own lint config.
  { ignores: ['dist', 'node_modules', 'drizzle', 'sdk', 'gateway', 'dashboard'] },
  ...tseslint.configs.recommended,
  prettier,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  {
    // Nest resolves constructor parameters from emitted type metadata, so
    // classes it injects must be imported as values, not types.
    files: [
      'src/**/*.controller.ts',
      'src/**/*.guard.ts',
      'src/**/*.module.ts',
      'ee/src/**/*.controller.ts',
    ],
    rules: { '@typescript-eslint/consistent-type-imports': 'off' },
  },
  { files: ['scripts/**/*.ts', 'ee/scripts/**/*.ts'], rules: { 'no-console': 'off' } },
);
