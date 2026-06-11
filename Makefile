# ConnectAI self-host convenience targets. The headline is `make selfhost`: from a
# clean checkout, one command brings the stack to a healthy, console-served state
# ready for the first-run wizard. See SELF_HOSTING.md for the full guide.

# --env-file feeds deploy/selfhost/.env into compose's ${VAR} interpolation (the
# infisical ENCRYPTION_KEY / AUTH_SECRET live there). `env_file:` alone does not do
# this, so the flag is required on direct compose calls. `make selfhost` wraps it.
COMPOSE := docker compose --env-file deploy/selfhost/.env -f docker-compose.selfhost.yml

.PHONY: selfhost selfhost-down selfhost-logs selfhost-ps selfhost-images

# One-command boot: create .env, provision Infisical, bring up the full stack,
# wait healthy, and print the next step (open the console + copy the setup token).
selfhost:
	bash scripts/selfhost/up.sh

# Tear the stack down (keeps the named volumes / data).
selfhost-down:
	$(COMPOSE) down

# Tail the api logs (the setup token is printed here at first boot).
selfhost-logs:
	$(COMPOSE) logs -f api

# Show service health at a glance.
selfhost-ps:
	$(COMPOSE) ps

# Build the prebuilt self-host images (api, loop-svc, console). Set PUSH=1 and a
# REGISTRY to publish. See scripts/selfhost/build-images.sh.
selfhost-images:
	bash scripts/selfhost/build-images.sh
