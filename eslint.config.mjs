import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/.next/**',
      '**/generated/**',
      '**/node_modules/**',
      '.turbo/**',
      '.worktrees/**',
      // Static VC deck (standalone browser HTML/JS, not a linted workspace).
      'pitch/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // Node globals for everything (api, packages, config, scripts) by default.
  {
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  // Browser globals scoped to the web SPA.
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
    },
  },
  prettier,
);
