# ConnectAI self-host convenience targets. The headline is `make selfhost`: from a
# clean checkout, one command brings the stack to a healthy, console-served state
# ready for the first-run wizard. See SELF_HOSTING.md for the full guide.

# --env-file feeds deploy/selfhost/.env into compose's ${VAR} interpolation (the
# infisical ENCRYPTION_KEY / AUTH_SECRET live there). `env_file:` alone does not do
# this, so the flag is required on direct compose calls. `make selfhost` wraps it.
COMPOSE := docker compose --env-file deploy/selfhost/.env -f docker-compose.selfhost.yml

.PHONY: selfhost selfhost-token selfhost-down selfhost-logs selfhost-ps selfhost-images

# One-command boot: create .env, provision Infisical, bring up the full stack,
# wait healthy, and print the next step (open the console + copy the setup token).
selfhost:
	bash scripts/selfhost/up.sh

# Print the one-time first-run setup token (the wizard asks for it). It is logged
# once at api boot and never exposed over the network, so reading it from the logs
# proves you control the host. Empty output means an operator already exists (the
# bootstrap surface is closed): use the login instead.
selfhost-token:
	@tok=$$($(COMPOSE) logs api 2>/dev/null | grep -oiE 'setup token: [A-Za-z0-9_-]+' | sed -E 's/^setup token: //I' | tail -1); \
	if [ -n "$$tok" ]; then echo "$$tok"; \
	else echo "No setup token found (the instance is already configured, or the api has not booted yet)."; fi

# Tear the stack down (keeps the named volumes / data).
selfhost-down:
	$(COMPOSE) down

# Tail the api logs (the setup token is printed here at first boot).
selfhost-logs:
	$(COMPOSE) logs -f api

# Show service health at a glance.
selfhost-ps:
	$(COMPOSE) ps

# Build the prebuilt self-host images (the merged api+worker `app` image + the
# console). Set PUSH=1 and a REGISTRY to publish. See scripts/selfhost/build-images.sh.
selfhost-images:
	bash scripts/selfhost/build-images.sh

# Boot from PUBLISHED images (no source build): pulls
# ghcr.io/connectai-os/connectai-{app,console} (CON-194: api + worker share the
# merged app image) and the infra images, pulls
# the two Ollama models, and brings the stack up. This is the no-source path the npx
# installer wraps (CON-130). Pin a tag with CONNECTAI_IMAGE_TAG=vX.Y.Z. Run from a
# checkout (uses deploy/selfhost/.env); a no-source box uses the docker compose
# command directly with --env-file (see SELF_HOSTING.md "Image-based boot").
.PHONY: selfhost-images-up
selfhost-images-up:
	docker compose --env-file deploy/selfhost/.env -f docker-compose.selfhost.images.yml up -d
