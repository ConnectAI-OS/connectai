# S3 — Inference fail-closed guard + BYO provider (plan)

Stage S3 of the self-host console epic. Branch `stage/s3-inference`. Implements TASK-5 (the Critical fail-closed guard) and TASK-23 (BYO hosted provider), per `engineering.md` ADR-4 and `product.md` REQ-E5/O3/O4/W4, AC-5.

## Goal

In **self-host** deployment mode, no path can reach ConnectAI's billed Vercel gateway: the text chokepoint (`dispatch-llm.ts`) AND the embeddings chokepoint (`embed.ts`) both throw a clear typed error before the gateway provider is ever invoked, regardless of how the model was selected (default, override, typo). The operator runs on local Ollama (default) or a BYO OpenAI-compatible hosted provider (their own base URL + key). Cloud mode is unchanged.

## Why the guard sits at the gateway-invocation chokepoint (not the resolvers)

ADR-4 / security F4: `resolveDefaultModel()` / `resolveDefaultEmbeddingModel()` pick OLLAMA only on the literal `COBRAIN_INFERENCE_PROVIDER==="ollama"`; every other value, typo, or explicit model override falls through to GATEWAY. Guarding in the resolvers is therefore **fail-open**. The only structural guarantee is to guard at the single point the gateway provider is actually invoked. We add that assertion inside `gateway.ts` itself: the exported `gatewayProvider` becomes a guarded wrapper whose call/`.textEmbeddingModel()` first asserts `deploymentMode !== "selfhost"`, then delegates to the real Vercel provider. A model-override of `CLAUDE_SONNET_4_6` (provider GATEWAY) that slips past every resolver still hits the guarded wrapper and throws. Both runners (`gatewayRunner` in dispatch-llm.ts, `gatewayEmbedRunner` in embed.ts) call through this one object, so neither can bypass it.

## Pieces

1. **`packages/inference/src/deployment.ts`** (new, no SDK import, no chokepoint concern):
   - `type DeploymentMode = "cloud" | "selfhost"`.
   - `resolveDeploymentMode(): DeploymentMode` from `COBRAIN_DEPLOYMENT_MODE`. Default `"cloud"`. Trimmed/lowercased. `"selfhost"`/`"self-host"` -> selfhost; `"cloud"`/unset/empty -> cloud; **any other value throws** (fail-closed config error: a typo must not silently default to cloud and re-open the gateway). Unit-tested.

2. **Fail-closed guard in `gateway.ts`** (TASK-5):
   - `class SelfHostGatewayForbiddenError extends Error` with a message that names the remediation: configure local Ollama (`COBRAIN_INFERENCE_PROVIDER=ollama`) or a BYO provider (`COBRAIN_INFERENCE_PROVIDER=byo` + `BYO_INFERENCE_BASE_URL`/`BYO_INFERENCE_API_KEY`).
   - `assertGatewayAllowed()`: throws `SelfHostGatewayForbiddenError` when `resolveDeploymentMode()==="selfhost"`.
   - The real Vercel provider is built lazily/once as `rawGatewayProvider`. The **exported** `gatewayProvider` is a guarded function object: calling `gatewayProvider(slug)` runs `assertGatewayAllowed()` then returns `rawGatewayProvider(slug)`; `gatewayProvider.textEmbeddingModel(slug)` does the same. Same call shape the two runners already use, so they are untouched. In cloud mode the assert is a no-op and the gateway behaves exactly as today.

3. **BYO provider (TASK-23)** — single chokepoint file `packages/inference/src/byo.ts`:
   - The ONLY legal importer of `@ai-sdk/openai-compatible`. Added to the eslint `no-restricted-imports`/`no-restricted-syntax` chokepoint allowlist (with `@ai-sdk/openai-compatible` added as a restricted import everywhere else), mirroring the gateway/`ai` discipline.
   - `byoProvider`: a guarded, lazily-built `createOpenAICompatible({ name, baseURL: BYO_INFERENCE_BASE_URL, apiKey: BYO_INFERENCE_API_KEY })`. Same `provider(slug)` (chat) and `provider.textEmbeddingModel(slug)` (embeddings) shape as the gateway provider, so the runners route to it with a one-line switch branch.
   - Missing `BYO_INFERENCE_BASE_URL` throws a clear config error (no silent fall-through to anything ConnectAI-billed).

4. **Catalog + resolver wiring (`models.ts`)**:
   - `InferenceProviderKind = "GATEWAY" | "OLLAMA" | "BYO"`.
   - Add `BYO_LOCAL` chat entry (`provider: BYO`, modelId from `BYO_CHAT_MODEL` default `gpt-4o-mini`) and `BYO_EMBED` embedding entry (`provider: BYO`, modelId from `BYO_EMBED_MODEL` default `text-embedding-3-small`, `dimensions: COBRAIN_EMBEDDING_DIM` = 1024).
   - `resolveDefaultModel()` / `resolveDefaultEmbeddingModel()`: provider chosen by `COBRAIN_INFERENCE_PROVIDER` — `ollama` -> OLLAMA, `byo` -> BYO, else GATEWAY. **Fail-closed cross-check**: in selfhost mode a resolved GATEWAY entry throws `SelfHostGatewayForbiddenError` at resolve time too (defence in depth; the chokepoint is the real guarantee). The resolvers stay convenience; the chokepoint stays the structural guard.

5. **Runner routing**:
   - `dispatch-llm.ts` `productionRunner`: add `case "BYO": return byoRunner(params)` where `byoRunner` calls `generateText({ model: byoProvider(modelId), ... })` (the `ai` helper is already legal here).
   - `embed.ts` `productionEmbedRunner`: add `case "BYO": return byoEmbedRunner(params)` calling `embedMany({ model: byoProvider.textEmbeddingModel(modelId), values, providerOptions: { openai: { dimensions } } })`. The existing 1024-dim fail-closed assertion in `runEmbedOnce` already validates BYO output; a BYO embed model that does not emit 1024 dims fails closed (documented for the operator).

6. **`GET /config` (`apps/api/src/routes/config.ts`)**: extend `inferenceMode` to `"local"` (ollama) | `"byo"` | `"hosted"` (gateway). Backward compatible: existing `local`/`hosted` values unchanged, `byo` is additive. Non-secret display fact only.

## Where the BYO key lives (design decision)

`packages/inference` has **no** `@connectai/vault` dependency and never has: the existing `AI_GATEWAY_API_KEY` is read from the process **env** by the gateway SDK. BYO follows the same convention — `BYO_INFERENCE_API_KEY` from env, read by the openai-compatible SDK at provider construction. The durable secret store remains the vault at the **bootstrap/API layer** (S2 wizard persists operator config to the vault); the bootstrap surface materializes the value into the process env that the inference package reads, exactly as `AI_GATEWAY_API_KEY` is supplied today. This keeps the inference package a pure, vault-free chokepoint. Noted as the deliberate default (env now, vault-at-boot wiring owned by the bootstrap stage), not a gap.

## Tests (prove AC-5 / REQ-W4)

`packages/inference/src/__tests__/deployment.test.ts` — resolver: default cloud, explicit selfhost (+ `self-host`), unknown throws.

`packages/inference/src/__tests__/selfhost-guard.test.ts`:
- **TEXT path**: selfhost mode, default model (GATEWAY) -> `dispatchLLMCall` returns an error whose message proves `SelfHostGatewayForbiddenError`; the real gateway provider is never constructed (spy on a `rawGatewayProvider` factory seam asserts 0 calls).
- **TEXT override**: an explicit `model: "CLAUDE_SONNET_4_6"` (GATEWAY) override in selfhost still throws (the model-override-that-would-fall-through case).
- **EMBED path**: selfhost mode, default embed (GATEWAY) -> `embed` returns the forbidden error; raw factory 0 calls.
- **EMBED override**: explicit `model: "PROD_EMBED"` in selfhost throws.
- **BYO routes to operator base URL**: with `COBRAIN_INFERENCE_PROVIDER=byo` + a stubbed BYO factory spy, text+embeddings construct the provider with the operator `baseURL`+`apiKey` (assert the spy saw the operator URL, NOT `ai-gateway.vercel.sh`).
- **Cloud unchanged**: cloud mode + GATEWAY default still reaches the (stubbed) gateway runner; existing dispatch/embed tests stay green.
- **Ollama unchanged**: selfhost + ollama still routes to the ollama runner (no throw).

The guard is tested at the chokepoint via real `dispatchLLMCall` / `embed` (not by calling the guard helper directly), so the test proves the gateway is never reached, not merely that a helper throws.

## Verification gates (all must pass, no faked green)

- `(cd packages/inference && npx vitest run)`
- `npm run typecheck`
- `(cd packages/inference && npx eslint src)` AND repo-root `npx eslint .` (the no-restricted-imports chokepoint rule lives at root)
- `apps/api` inference-touching tests (config route).

## Commit plan (TDD, per unit)

1. deployment resolver: failing test -> impl -> pass.
2. eslint allowlist + BYO chokepoint file `byo.ts`.
3. gateway guard (`SelfHostGatewayForbiddenError` + guarded `gatewayProvider` + raw factory seam): failing chokepoint test (text+embed forbidden) -> impl -> pass.
4. catalog BYO kind + resolver fail-closed cross-check + runner BYO branches: failing BYO-routing test -> impl -> pass.
5. `GET /config` inferenceMode byo.
6. plan doc + lock/pkg dep.
