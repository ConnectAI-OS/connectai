// Chats route. Workspace-scoped persisted Brain chat transcripts. Answer
// generation stays in the existing query router; this resource owns history.

import type { PrismaClient } from "@connectai/database";
import type { ControllerDefinition } from "../transport/types.js";
import { defineRoute } from "../transport/types.js";
import {
  DeleteChatSchema,
  GetChatSchema,
  GetChatsSchema,
  PostChatMessageSchema,
  PostChatSchema,
} from "../openapi/registry.js";
import { createChatsController } from "../controllers/chats.controller.js";

export function createChatsRoutes(prisma: PrismaClient): ControllerDefinition {
  const handlers = createChatsController(prisma);
  return {
    basePath: "/chats",
    routes: [
      defineRoute({
        method: "GET",
        path: "",
        summary: "List persisted workspace chats",
        tags: ["chats"],
        schema: GetChatsSchema,
        handler: handlers.list,
        options: { authRequired: true },
      }),
      defineRoute({
        method: "POST",
        path: "",
        summary: "Create a chat from the first question",
        tags: ["chats"],
        schema: PostChatSchema,
        handler: handlers.create,
        options: { authRequired: true },
      }),
      defineRoute({
        method: "GET",
        path: "/:id",
        summary: "Get a persisted chat transcript",
        tags: ["chats"],
        schema: GetChatSchema,
        handler: handlers.get,
        options: { authRequired: true },
      }),
      defineRoute({
        method: "POST",
        path: "/:id/messages",
        summary: "Append a question and answer to a chat",
        tags: ["chats"],
        schema: PostChatMessageSchema,
        handler: handlers.append,
        options: { authRequired: true },
      }),
      defineRoute({
        method: "DELETE",
        path: "/:id",
        summary: "Soft-delete a chat",
        tags: ["chats"],
        schema: DeleteChatSchema,
        handler: handlers.delete,
        options: { authRequired: true },
      }),
    ],
  };
}
