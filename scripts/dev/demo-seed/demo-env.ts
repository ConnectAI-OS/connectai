// Demo defaults, imported FIRST by the demo entry scripts (run.ts + the prove-* scripts), BEFORE any
// @connectai/database import, because the prisma singleton resolves DATABASE_URL at import time. Every
// default is "set only if unset", so a real env var (or .env.local, loaded earlier by load-env-local)
// always wins; this just lets the demo commands work out of the box against the standard demo stack
// (docker-compose.selfhost.yml: pgvector on :5432, ollama on :11434). No em dashes (CLAUDE.md).
//
// INFERENCE POSTURE (CON-46): the LIVE founder demo runs the bounded agent loop (CON-45 made the loop
// the only execution strategy) against a capable HOSTED Claude Sonnet-class model via the ConnectAI
// gateway, because the small local qwen3.5 is not demo-grade for the agentic loop decider. So the demo
// default here is the GATEWAY path: COBRAIN_INFERENCE_PROVIDER is left UNSET (unset => hosted gateway),
// which routes text to anthropic/claude-sonnet-4-6 and embeddings to the gateway openai embed slug,
// both under one AI_GATEWAY_API_KEY (sourced from .env.local / the demo env, never committed).
//
// OFFLINE FALLBACK (OSS self-hosters, degraded but fully offline): opt into local Ollama explicitly:
//   COBRAIN_INFERENCE_PROVIDER=ollama npm run demo:seed   # then demo:prove
// The OLLAMA_* defaults below are inert in gateway mode (only read when the provider is ollama) and
// make that offline override work with no extra flags. Seed and prove MUST use the SAME provider so the
// corpus and the query embed into the same vector space (re-seed after switching providers).
function setDefault(key: string, value: string): void {
  if (!process.env[key]) process.env[key] = value;
}

setDefault("DATABASE_URL", "postgresql://connectai:change-me-postgres@localhost:5432/connectai");
// NB: COBRAIN_INFERENCE_PROVIDER is intentionally NOT defaulted here. Unset => the hosted gateway
// (the blessed demo path). Set it to "ollama" for the offline fallback (see header).
setDefault("OLLAMA_BASE_URL", "http://127.0.0.1:11434");
setDefault("OLLAMA_MODEL", "qwen3.5:latest");
setDefault("OLLAMA_EMBED_MODEL", "mxbai-embed-large");
setDefault("NODE_ENV", "development");
