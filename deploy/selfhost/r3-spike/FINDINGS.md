# CON-128 — R3 inference bridge + hot-swap failover spike: FINDINGS

> Throwaway-grade spike that de-risks the board-locked R3 inference posture
> (CON-75 plan rev #7): **Ollama embeddings + Claude-subscription chat through a
> local OpenAI-compatible proxy, with automatic hot-swap failover to a local
> Ollama model on Claude exhaustion and auto-recovery, zero ConnectAI code
> change (BYO + LiteLLM only).** This note is the input Child B (CON-129) wires
> into the durable stack.

Proven on 2026-06-15 against the running self-host stack (the same images the
one-command installer `npx @connectai/selfhost@0.1.0` boots; CON-127). The R3
seam is **pure BYO env + a sidecar**, so it drops onto the installer output with
no source change — see "How this rides the installer" below.

## TL;DR for Child B (the three named unknowns, resolved)

1. **Networking option that won: 3c (loopback terminator sidecar).** A tiny
   stdlib-`net` TCP forwarder (`loopback-terminator.cjs`) runs *inside the api
   container's network namespace*, binds `127.0.0.1:8787` (so ConnectAI's
   `byo.ts` loopback-only-http rule is satisfied with a genuine loopback host),
   and pipes every connection to the host LiteLLM proxy via
   `host.docker.internal:8787`. Plaintext never leaves the box.
   - Why not 3a/3b: on a Docker-Desktop host, `network_mode: host` joins the
     Docker VM namespace (not the real host), so the host-loopback proxy is
     unreachable at `127.0.0.1`; only `host.docker.internal` reaches the host and
     that name is non-loopback, which `byo.ts` would force to https. On a
     **native-Linux docker host, `network_mode: host` works and the terminator
     is unnecessary** — Child B should branch on host type (terminator sidecar
     for Docker-Desktop/rootless; `network_mode: host` for native).

2. **The `claude -p` exhaustion signal.** `claude -p --output-format json`
   surfaces a subscription usage/rate limit across several surfaces; the bridge
   matches all of them defensively (`bridge.py:detect_exhaustion`):
   - `api_error_status == 429` in the JSON envelope, **and/or**
   - text (in JSON `result`/`error`/`subtype`, or stderr) matching
     `usage limit reached | rate limit | too many requests | quota | overloaded
     | resets? at | limit will reset`, **and/or**
   - a non-zero exit code whose text mentions `limit|quota|rate` (a bare crash
     is surfaced as 5xx instead, not failover).
   - **Reset time → Retry-After:** a parsed reset epoch (`reset...<unix-ts>`)
     becomes the `Retry-After` value; otherwise `BRIDGE_DEFAULT_COOLDOWN_S` (60s).
   - The bridge maps exhaustion to **HTTP 429 + `Retry-After`** so LiteLLM fails
     over immediately and cools Claude down for the reset window, not the 5s
     default.
   - **Repeatable demo without burning real quota:** `POST /__sim/exhaust?secs=N`
     forces 429 for N seconds; `POST /__sim/clear` clears it. The real detector
     stays active; the sim only forces it on demand. (Production note for Child
     B: capture one real exhaustion envelope when convenient to confirm the
     exact `api_error_status`/`result` wording on the current CLI version, then
     trim the regex. The defensive matcher already covers the known variants.)

3. **LiteLLM router + cooldown config** (`litellm.config.yaml`):
   - `model_list`: `claude-sub` (→ bridge `127.0.0.1:8788/v1`, order 1),
     `qwen-fallback` (→ `ollama_chat/qwen3.5:latest`, `num_ctx: 16384` so 6.6GB
     weights + KV + the 0.7GB embedder stay under the 10GB RTX 3080),
     `mxbai-embed-large` (→ Ollama, 1024-dim).
   - `router_settings.fallbacks: [{ "claude-sub": ["qwen-fallback"] }]`,
     `num_retries: 0`, `allowed_fails: 0` (a 429 means "exhausted" → fail over
     immediately, don't hammer `claude -p`), `cooldown_time: 60` default
     (overridden by the bridge's `Retry-After`).
   - `litellm_settings.drop_params: true` (mxbai rejects an embeddings
     `dimensions` param; drop instead of erroring).
   - Auth: `master_key` only (throwaway). Child B: virtual keys + TLS terminate.

## Exit criteria — evidence

| # | Criterion | Verdict | Evidence file |
|---|-----------|---------|---------------|
| 1 | Chat completion ConnectAI(byo) → LiteLLM → `claude -p` | **PASS** | `criteria-12-fresh.log` (proxy), `driver-connectai-layer.log` (`dispatchLLMCall` → `DISPATCH-CLAUDE-OK`), `bridge-access.log` |
| 2 | Embedding ConnectAI(byo) → LiteLLM → Ollama mxbai (1024-dim) | **PASS** | `criteria-12-fresh.log` (dim 1024), `driver-connectai-layer.log` (`embed` dim=1024) |
| 3 | Container→host-CLI networking resolved | **PASS — option 3c** | `loopback-terminator.cjs`; terminator returns proxy `/health` 200 from inside the api netns |
| 4 | Gateway fail-closed (no `ai-gateway.vercel.sh`) | **PASS** | `driver-connectai-layer.log`: a GATEWAY model override is **refused in code** with `SELF_HOST_GATEWAY_FORBIDDEN`/403; api in `selfhost` mode; 0 vercel calls in api+loop-svc logs; proxy upstreams are only bridge + Ollama |
| 5 | Hot-swap auto-failover (no restart, no human) + recovery | **PASS** | `swap-demo-fresh.log` (Claude → forced-exhaustion → qwen3.5 → cooldown → Claude, through the exact BYO loopback URL), `bridge-access.log` (429+Retry-After), `proxy-swap-evidence.log` + `litellm-debug.log` (LiteLLM "Falling back to qwen-fallback" + cooldown) |
| 6 | Real grounded `ask` (Claude compose, Ollama embed) | **Seam PASS; e2e gated by query-engine fixture** | Both halves proven: query embedded by Ollama via BYO retrieves the seeded chunk at **0.8639 cosine**; Claude composes via `dispatchLLMCall` (criterion 1). The full `routeAndAnswer` *declined* over the single hand-seeded chunk because the query engine classified the questions to a document/finance **kind** and applied a capability-gap decline — query-engine routing behavior over a synthetic fixture, **not** an R3 inference gap. A realistically-seeded brain (the installer + a normal sync) removes this. |

## How this rides the one-command installer (CON-127)

The installer boots an image-based compose stack in `ollama` inference mode. R3
is the **same stack + a BYO overlay**, no rebuild:

1. Set on api + loop-svc: `COBRAIN_INFERENCE_PROVIDER=byo`,
   `BYO_INFERENCE_BASE_URL=http://127.0.0.1:8787/v1`, `BYO_CHAT_MODEL=claude-sub`,
   `BYO_EMBED_MODEL=mxbai-embed-large`, `BYO_INFERENCE_API_KEY=<master_key>`
   (`COBRAIN_DEPLOYMENT_MODE=selfhost` already set by the installer).
2. Add the loopback-terminator as a sidecar sharing the api netns (Docker
   Desktop), or use `network_mode: host` (native Linux).
3. Run the host-side LiteLLM proxy + `claude -p` bridge as the host user that
   owns the logged-in `claude` session.
4. Pre-pull `qwen3.5:latest` (failover) alongside the installer's
   `qwen2.5:1.5b` + `mxbai-embed-large`.

That is exactly Child B's (CON-129) durable wiring.

## Rig contents (this directory)

- `bridge.py` — OpenAI-compatible shim over `claude -p` (+ exhaustion detector + sim switch).
- `litellm.config.yaml` — the router/fallback/cooldown config above.
- `loopback-terminator.cjs` — networking option 3c sidecar.
- `driver.ts` / `driver-connectai-layer.log` — faithful run through ConnectAI's real `@connectai/inference` chokepoints (`dispatchLLMCall`, `embed`, gateway fail-closed).
- `swap-probe.cjs` / `swap-demo-fresh.log` — the Claude→Ollama→Claude swap through the BYO loopback URL.
- `ask-driver.ts` / `ask-driver-run.ts` — `routeAndAnswer` over a seeded brain (criterion 6).
- `criteria-12-fresh.log`, `bridge-access.log`, `proxy-swap-evidence.log`, `litellm-debug.log` — captured evidence.

## How to reproduce

```bash
# 1. host: LiteLLM proxy on loopback (the bridge + ollama must be up)
litellm --config litellm.config.yaml --port 8787 --host 127.0.0.1 &
# 2. host: claude -p bridge (runs as the user with the logged-in claude session)
python3 bridge.py &                                   # listens 127.0.0.1:8788
# 3. api netns: loopback terminator sidecar (Docker Desktop)
#    -> binds 127.0.0.1:8787 in the container, forwards to host.docker.internal:8787
# 4. point ConnectAI at it (BYO env above) and ask.
# Force the swap:  curl -XPOST 127.0.0.1:8788/__sim/exhaust?secs=40
# Clear it:        curl -XPOST 127.0.0.1:8788/__sim/clear
```
