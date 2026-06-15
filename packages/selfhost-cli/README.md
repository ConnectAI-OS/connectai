# @connectai/selfhost

One-command self-host installer for [ConnectAI](https://github.com/joi-fairshare/connectai). Takes a clean machine (only **Docker + Node**) to a running, health-checked company-brain in one command, **with no source clone and no local image build**.

```bash
npx @connectai/selfhost run
# or:
npm i -g @connectai/selfhost && connectai run
```

That is the entire happy path. The CLI pulls prebuilt images, writes a hardened `.env`, boots the stack, pulls the local inference models, and prints the console URL + your single next step.

## What `run` does

1. **Pre-flight** (Node-native): verifies a running Docker daemon + Compose v2. Warns (does not block) if RAM/disk is below the ~8 GB footprint. Errors are copy-pasteable.
2. **Materialize** the bundled deploy assets into a working dir (default `~/.connectai`, override `--dir`): BackendEngineer's canonical image-based `docker-compose.selfhost.images.yml`, `.env.example`, and the boot scripts. You never fetch source.
3. **Generate `.env`**: copies the example, then fills the secrets with a CSPRNG (`crypto.randomBytes`): `INFISICAL_*`, **`ENCRYPTION_SECRET`** (32 bytes / 64 hex), and a strong **`POSTGRES_PASSWORD`** (with `DATABASE_URL` updated to match). Written `chmod 600`. **Idempotent**: it never overwrites a value you already set, and a second run is a no-op. Secrets are local-only: never logged, never transmitted.
4. **Boot**: delegates to the bundled `up.sh`, which `docker compose pull`s the prebuilt GHCR images (default tag `v0.1.0`), brings up Infisical, provisions the vault identity, brings up the full stack, and waits for the API `/health` + the console.
5. **Models**: the compose's first-class `model-pull` init service pulls `qwen2.5:1.5b` (chat) + `mxbai-embed-large` (embed) into the bundled Ollama and gates the loop worker so ingest never runs before the embedder is ready. `--model` selects the chat model; `--no-pull` brings up api + console only (no download), so the brain is still reachable and you can pull a model later from the wizard.
6. **Print** the console URL, the setup-token command, and the next step.

## Commands

| Command | What it does |
| --- | --- |
| `run` (default) | the full install + boot above |
| `down` | stop the stack (`down -v` also removes volumes / wipes the brain) |
| `logs` | tail stack logs (e.g. `connectai logs api`) |
| `token` | print the one-time first-run setup token (from the api logs) |
| `help` / `version` | usage / version |

## Flags

| Flag | Meaning |
| --- | --- |
| `--dir <path>` | working directory (default `~/.connectai`) |
| `--model <name>` | chat model to pull (default `qwen2.5:1.5b`) |
| `--no-pull` | skip the model pull |
| `--tag <tag>` | GHCR image tag to run (default: the pinned bundled tag; also `CONNECTAI_IMAGE_TAG`) |
| `--yes`, `-y` | non-interactive (already the default; accepted for CI) |

## Requirements

- **Docker** with the Compose v2 plugin, daemon running.
- **Node >= 18** (for `npx`).
- That is it. No git, no clone, no source, no local image build.

## Notes

- **localhost is the v1 target.** The prebuilt console image bakes its API base URL at publish time to `http://localhost:4000`. The canonical compose ships a runtime API-base seam (the console entrypoint writes `/config.js` from `CONSOLE_API_BASE_URL` at container start and prefers it over the baked value), so a remote origin is a config change, not a rebuild; full remote serving is the documented follow-up.
- The first run downloads several GB (images + models) and can take a few minutes; re-runs are fast and idempotent.
- This is a thin front door over the same hardened `up.sh` boot engine and the canonical `docker-compose.selfhost.images.yml`; it does not re-implement orchestration or fork the compose. The bundled compose is BackendEngineer's file verbatim (CON-130), consumed through the `${CONNECTAI_IMAGE_TAG}` / `${CONNECTAI_ENV_FILE}` seams.

## License

[BUSL-1.1](https://github.com/joi-fairshare/connectai/blob/main/LICENSE). Development, testing, and evaluation use need no license; production use requires a commercial license. The self-host runtime guard fail-closes at run time, so a public image gives nothing away.
