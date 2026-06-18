# Contributing to ConnectAI

Thanks for your interest. ConnectAI is source-available under the [Business Source License 1.1](./LICENSE); contributions are welcome under the same terms.

## Prerequisites

- **Node 22** (see `.nvmrc`; `engines.node >=20`). With nvm: `nvm use`.
- **Docker** (with the Compose plugin). The dev stack runs Postgres, Redis, and Infisical as containers.
- **`python3`, `curl`, `openssl`, `lsof`** on PATH (the dev-stack script uses them for Infisical provisioning and port management).
- A **JRE** for the Firebase Auth emulator (`sudo apt-get install -y default-jre`). Auth is always verified through Firebase; the emulator signs the tokens the API verifies in local dev. There is no auth bypass.
- **Ollama** for local inference (`ollama serve`), so the brain runs with no hosted key. Pull the models the catalog pins:
  ```bash
  ollama pull qwen3.5:latest        # text
  ollama pull mxbai-embed-large     # 1024-dim embeddings
  ```

## Setup

```bash
cp .env.local.example .env.local   # optional; dev:stack also fills in Infisical creds
npm install                        # installs + links the @connectai/* workspaces
npm run dev:stack                  # boots the full local stack; Ctrl+C tears it down
npm run test:agent-worktree        # optional, proves concurrent issue isolation
```

`npm run dev:stack` is the one-command loop. It starts Postgres (`pgvector/pgvector:pg16`), Redis, Infisical (and provisions a machine identity), the Firebase Auth emulator, runs `prisma migrate deploy` + seed, then starts the API (Fastify, :4000) and web (Vite, :5173). It is always-on; there are no opt-out flags. Press Ctrl+C and the trap removes the containers and stops the dev servers.

> The Postgres image **must** be `pgvector/pgvector:pg16`. The brain schema declares a `vector(1024)` column plus an HNSW index; vanilla `postgres` lacks the `vector` extension and the migration fails.

## The build loop

```bash
npm run typecheck   # tsc across every workspace (turbo)
npm run lint        # eslint
npm run test        # vitest across every workspace
npm run format      # prettier --write
```

Run all four before opening a PR. CI runs the same.

### OpenAPI client

`apps/api` emits `apps/api/openapi/openapi.json` and `apps/web` consumes a generated client from it (both artifacts are committed for offline builds). After changing a route:

```bash
npm run openapi        # regenerate openapi.json + the web client
npm run openapi:check  # verify the committed artifacts are up to date (CI runs this)
```

## Concurrent agents: isolate your worktree

Engineering agents must **never share a single checkout's HEAD**. Two runs working in the same working directory race on `HEAD`, and one run's commit can silently land on the other's branch (this happened once: [CON-10] -> fixed in [CON-23]). The guard is git-native, cheap, and required whenever more than one engineering run can be live at once:

```bash
# Create-or-reuse the isolated worktree for THIS issue and check out your branch in it.
# Keyed by $PAPERCLIP_TASK_ID when present, so later heartbeats for the same issue
# reuse the same checkout while sibling issues still get different directories.
cd "$(scripts/agent-worktree.sh ensure my-feature-branch)"
# ...do all your edits / commits here, never in the primary checkout...
scripts/agent-worktree.sh remove my-feature-branch   # when the run's work is merged/abandoned
```

Worktrees live under the gitignored `.worktrees/<key>` and share the repo object store (no re-clone). `git` itself refuses to check the same branch out in two worktrees, so cross-contamination fails loudly instead of corrupting silently. Reusable across heartbeats: the same issue id always resolves to the same worktree, and sibling issues resolve to different directories. Prove the guarantee anytime with `scripts/test/agent-worktree-isolation.test.sh` (it spins up two concurrent runs and asserts zero cross-contamination).

[CON-10]: ../../CON/issues/CON-10
[CON-23]: ../../CON/issues/CON-23

## Conventions

- **No em dashes in prose** (including comments and docs). Use commas, colons, periods, or parentheses. See `CLAUDE.md`.
- **One issue, one worktree.** Every code-writing issue owns its own isolated worktree via `scripts/agent-worktree.sh ensure <branch>` (see "Concurrent agents" above). Later heartbeats for that issue reuse the same checkout. Never commit from the shared primary checkout while another issue may be active.
- **Governed-raw data rules are binding.** Any durable table or column that touches provider content must comply with [`.claude/rules/database.md`](./.claude/rules/database.md): no secrets in the DB (they live in the vault), raw lives only in the key-separated `Chunk.rawText` zone, every durable row carries a breadcrumb, and everything is RLS-scoped to its workspace. Read it before touching the schema.
- **Follow existing patterns.** Connectors conform to the `@connectai/connectors-core` contract; the inference chokepoint (`@connectai/inference`) is the only legal entry point for model and embedding calls.
- Keep units small and well-bounded. A file that has grown large is usually doing too much.

## Pull requests

- Branch from `main`. Keep PRs focused on one change.
- Make sure `typecheck`, `lint`, `test`, and `openapi:check` pass.
- Write a description that explains the *why*, not just the *what*.
- **Sign off your commits** (DCO): `git commit -s`. This certifies you wrote the change and can submit it under the project license.

## Reporting issues

Use GitHub issues. For a bug, include what you did, what you expected, what happened, and the relevant logs (with secrets redacted). For a security issue, please email `joi@stafr.app` or `sebastian@stafr.app` rather than opening a public issue.
