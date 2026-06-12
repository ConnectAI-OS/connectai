# ConnectAI top-level convenience targets.
#
# The headline target is the one-command self-host stand-up:
#
#   make selfhost          # clone -> queryable DB + live MCP connect surface
#
# Everything self-host related is a thin wrapper over docker-compose.selfhost.yml
# and scripts/selfhost/*. See deploy/selfhost/README.md for the full walkthrough.

COMPOSE := docker compose -f docker-compose.selfhost.yml

.DEFAULT_GOAL := help

.PHONY: help selfhost selfhost-down selfhost-nuke selfhost-logs selfhost-ps

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) \
		| awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

selfhost: ## Stand up the full self-host stack (idempotent). Add ARGS="--skip-models" to skip the model pull.
	@./scripts/selfhost/up.sh $(ARGS)

selfhost-ps: ## Show the status of the self-host services
	@$(COMPOSE) ps

selfhost-logs: ## Tail the api (DB + MCP core) logs
	@$(COMPOSE) logs -f api

selfhost-down: ## Stop the stack, keep the data volumes
	@$(COMPOSE) down

selfhost-nuke: ## Stop the stack AND drop the data volumes (DESTROYS the brain DB)
	@$(COMPOSE) down -v
