# API Route Conventions

This API scaffold uses Fastify plugins and the same response envelope shape observed in FairShareEstate: `{ ok: true, data }` or `{ ok: false, error }`.

Current routes are read-only fixture routes. Future mutating routes must:

- derive `workspaceId` from `request.workspaceContext`, not from client bodies,
- require explicit owner approval for external mutation,
- return a ledger receipt, pending state, or failure state,
- validate request and response data with shared contracts,
- avoid durable raw provider content in logs, fixtures, ledgers, or responses.

