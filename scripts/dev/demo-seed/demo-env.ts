// Self-host-local demo defaults. Imported FIRST by the demo entry scripts (run.ts + the prove-*
// scripts), BEFORE any @connectai/database import, because the prisma singleton resolves DATABASE_URL
// at import time. Every default is "set only if unset", so a real env var (or the docker-compose env)
// always wins; this just lets `npm run demo:seed` work out of the box against the standard self-host
// stack (docker-compose.selfhost.yml: pgvector on :5432, ollama on :11434). No em dashes (CLAUDE.md).
function setDefault(key: string, value: string): void {
  if (!process.env[key]) process.env[key] = value;
}

setDefault("DATABASE_URL", "postgresql://connectai:change-me-postgres@localhost:5432/connectai");
setDefault("COBRAIN_INFERENCE_PROVIDER", "ollama");
setDefault("OLLAMA_BASE_URL", "http://127.0.0.1:11434");
setDefault("OLLAMA_MODEL", "qwen3.5:latest");
setDefault("OLLAMA_EMBED_MODEL", "mxbai-embed-large");
// Local-model reliability (S4_FINDINGS.md): the agentic loop is unreliable on qwen3.5, so the in-process
// `ask` proof uses oneshot. The API container needs this in ITS env too for the MCP/web ask path.
setDefault("QUERY_LOOP_MODE", "oneshot");
setDefault("NODE_ENV", "development");
