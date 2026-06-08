-- Add explicit chat-turn correlation and ordering. createdAt remains display/audit
-- metadata; turnId pairs user/assistant rows and turnOrdinal orders turns.
ALTER TABLE "ChatMessage"
  ADD COLUMN "turnId" TEXT,
  ADD COLUMN "turnOrdinal" INTEGER;

CREATE INDEX "ChatMessage_workspaceId_chatId_turnOrdinal_idx"
  ON "ChatMessage"("workspaceId", "chatId", "turnOrdinal");

CREATE UNIQUE INDEX "ChatMessage_workspaceId_chatId_turnOrdinal_role_key"
  ON "ChatMessage"("workspaceId", "chatId", "turnOrdinal", "role");
