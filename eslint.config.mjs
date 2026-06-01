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

  // ---- CHOKEPOINT RULE (F3 inference chokepoint) ---------------------------
  // The model SDK (@anthropic-ai/sdk) may be imported ONLY from
  // packages/inference/src/dispatch-llm.ts. Every other model call in
  // cobrain must route through @cobrain/inference's dispatchLLMCall, so a
  // future change cannot bypass the budget gate, the audit hook, the
  // retry/timeout envelope, or the overload circuit by direct-importing the
  // SDK. CI failure, not a code-review finding (Stafr's posture, rev6 /
  // arch-3 + sec-8). The single legal importer is in `ignores`.
  {
    files: ['**/*.ts'],
    ignores: ['packages/inference/src/dispatch-llm.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@anthropic-ai/sdk',
              message:
                'CHOKEPOINT: import the model SDK only from packages/inference/src/dispatch-llm.ts. Use dispatchLLMCall from @cobrain/inference.',
            },
          ],
          patterns: [
            {
              group: ['@anthropic-ai/sdk/*'],
              message:
                'CHOKEPOINT: import the model SDK only from packages/inference/src/dispatch-llm.ts. Use dispatchLLMCall from @cobrain/inference.',
            },
          ],
        },
      ],
      // no-restricted-imports only inspects static import/export...from, so a
      // dynamic import('@anthropic-ai/sdk') would slip past the chokepoint.
      // Close that hole with an AST rule on the dynamic-import expression.
      'no-restricted-syntax': [
        'error',
        {
          selector: "ImportExpression > Literal[value=/^@anthropic-ai\\/sdk(\\/.*)?$/]",
          message:
            'CHOKEPOINT: import the model SDK only from packages/inference/src/dispatch-llm.ts. Use dispatchLLMCall from @cobrain/inference.',
        },
      ],
    },
  },

  prettier,
);
