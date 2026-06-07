-- Add workspace-scoped persisted Brain chats. Chats are soft-deleted with deletedAt.
-- Messages persist both owner questions and ConnectAI answer snapshots.
CREATE TYPE "ChatMessageRole" AS ENUM ('USER', 'ASSISTANT');

CREATE TABLE "Chat" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "Chat_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ChatMessage" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "chatId" TEXT NOT NULL,
  "role" "ChatMessageRole" NOT NULL,
  "content" TEXT NOT NULL,
  "answerSnapshot" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ChatMessage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Chat_id_workspaceId_key" ON "Chat"("id", "workspaceId");
CREATE INDEX "Chat_workspaceId_deletedAt_updatedAt_idx" ON "Chat"("workspaceId", "deletedAt", "updatedAt");

CREATE UNIQUE INDEX "ChatMessage_id_workspaceId_key" ON "ChatMessage"("id", "workspaceId");
CREATE INDEX "ChatMessage_workspaceId_chatId_createdAt_idx" ON "ChatMessage"("workspaceId", "chatId", "createdAt");
CREATE INDEX "ChatMessage_workspaceId_chatId_role_createdAt_idx" ON "ChatMessage"("workspaceId", "chatId", "role", "createdAt");

ALTER TABLE "Chat"
  ADD CONSTRAINT "Chat_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ChatMessage"
  ADD CONSTRAINT "ChatMessage_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ChatMessage"
  ADD CONSTRAINT "ChatMessage_chatId_workspaceId_fkey"
  FOREIGN KEY ("chatId", "workspaceId") REFERENCES "Chat"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
