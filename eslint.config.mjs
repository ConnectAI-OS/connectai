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
  // All model calls route through @connectai/inference. The Vercel AI Gateway
  // SDK (@ai-sdk/gateway) and the AI SDK call helpers (`ai`: generateText /
  // embedMany) may be imported ONLY from the inference chokepoint files
  // (gateway.ts builds the provider; dispatch-llm.ts and embed.ts are the two
  // runners). Every other model call must go through dispatchLLMCall / embed,
  // so a future change cannot bypass the budget gate, the audit hook, the
  // retry/timeout envelope, or the funds circuit by direct-importing the SDK.
  // CI failure, not a code-review finding (predecessor's posture). The three legal
  // importers are in `ignores`.
  {
    files: ['**/*.ts'],
    ignores: [
      'packages/inference/src/gateway.ts',
      'packages/inference/src/dispatch-llm.ts',
      'packages/inference/src/embed.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@ai-sdk/gateway',
              message:
                'CHOKEPOINT: import the gateway SDK only from packages/inference/src/gateway.ts. Use dispatchLLMCall / embed from @connectai/inference.',
            },
            {
              name: 'ai',
              message:
                'CHOKEPOINT: the AI SDK call helpers (generateText / embedMany) belong only in the inference runners. Use dispatchLLMCall / embed from @connectai/inference.',
            },
          ],
          patterns: [
            {
              group: ['@ai-sdk/gateway/*'],
              message:
                'CHOKEPOINT: import the gateway SDK only from packages/inference/src/gateway.ts. Use dispatchLLMCall / embed from @connectai/inference.',
            },
          ],
        },
      ],
      // no-restricted-imports only inspects static import/export...from, so a
      // dynamic import() would slip past the chokepoint. Close that hole with
      // AST rules on the dynamic-import expressions.
      'no-restricted-syntax': [
        'error',
        {
          selector: "ImportExpression > Literal[value=/^@ai-sdk\\/gateway(\\/.*)?$/]",
          message:
            'CHOKEPOINT: import the gateway SDK only from packages/inference/src/gateway.ts. Use dispatchLLMCall / embed from @connectai/inference.',
        },
        {
          selector: "ImportExpression > Literal[value='ai']",
          message:
            'CHOKEPOINT: the AI SDK call helpers belong only in the inference runners. Use dispatchLLMCall / embed from @connectai/inference.',
        },
      ],
    },
  },

  prettier,
);
