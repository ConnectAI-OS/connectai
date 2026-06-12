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
  // Browser globals scoped to the web SPA, the self-host console, and the shared
  // UI package (all render in the browser: window.location, DOM, etc.).
  {
    files: [
      'apps/web/**/*.{ts,tsx}',
      'apps/selfhost-console/**/*.{ts,tsx}',
      'packages/ui/**/*.{ts,tsx}',
    ],
    languageOptions: {
      globals: { ...globals.browser },
    },
  },

  // ---- CHOKEPOINT RULE (F3 inference chokepoint) ---------------------------
  // All model calls route through @connectai/inference. The provider-SDK
  // construction imports (the Vercel AI Gateway SDK @ai-sdk/gateway, and the
  // BYO OpenAI-compatible SDK @ai-sdk/openai-compatible) and the AI SDK call
  // helpers (`ai`: generateText / embedMany) may be imported ONLY from the
  // inference chokepoint files:
  //   - gateway.ts                 builds the (cloud) Vercel gateway provider
  //   - byo.ts                     builds the (self-host) operator BYO provider
  //   - dispatch-llm.ts / embed.ts the two call-helper runners
  // Every other model call must go through dispatchLLMCall / embed, so a future
  // change cannot bypass the budget gate, the audit hook, the retry/timeout
  // envelope, the funds circuit, OR the self-host fail-closed guard by
  // direct-importing a provider SDK. CI failure, not a code-review finding
  // (Stafr's posture). The legal importers are in `ignores`.
  //
  // S3 NOTE: @ai-sdk/openai-compatible is the BYO provider SDK (TASK-23). It is
  // confined to byo.ts the same way @ai-sdk/gateway is confined to gateway.ts,
  // so the only hosted provider that can ever be constructed in self-host mode
  // is the operator's own (their baseURL + key), never ConnectAI's billed one.
  {
    files: ['**/*.ts'],
    ignores: [
      'packages/inference/src/gateway.ts',
      'packages/inference/src/byo.ts',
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
              name: '@ai-sdk/openai-compatible',
              message:
                'CHOKEPOINT: import the BYO OpenAI-compatible SDK only from packages/inference/src/byo.ts. Use dispatchLLMCall / embed from @connectai/inference.',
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
            {
              group: ['@ai-sdk/openai-compatible/*'],
              message:
                'CHOKEPOINT: import the BYO OpenAI-compatible SDK only from packages/inference/src/byo.ts. Use dispatchLLMCall / embed from @connectai/inference.',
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
          selector:
            "ImportExpression > Literal[value=/^@ai-sdk\\/openai-compatible(\\/.*)?$/]",
          message:
            'CHOKEPOINT: import the BYO OpenAI-compatible SDK only from packages/inference/src/byo.ts. Use dispatchLLMCall / embed from @connectai/inference.',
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
