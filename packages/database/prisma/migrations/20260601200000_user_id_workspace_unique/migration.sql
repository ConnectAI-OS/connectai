-- F1 auth/tenancy spine: defense-in-depth composite unique on the worked tenant table.
-- Backs the default-deny scoped lookup (where: { id, workspaceId }) with an index and makes
-- a cross-tenant id collision impossible at the DB level.

-- CreateIndex
CREATE UNIQUE INDEX "User_id_workspaceId_key" ON "User"("id", "workspaceId");
