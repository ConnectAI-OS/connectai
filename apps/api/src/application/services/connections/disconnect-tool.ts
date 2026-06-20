// disconnect_source tool body (M8-3, agent parity). The tool-bus path that maps
// 1:1 to the DELETE /connections/:provider route: BOTH call the same shared
// `disconnectProvider` service, so the agent loop can disconnect a source
// exactly as the UI does (PLAN.md section 2: every UI mutation maps to an
// api/tool-bus path; there is no UI-only state).
//
// It is an ACTION (it mutates connection lifecycle + drops a vault credential),
// but requiresApproval:false: a disconnect is an administrative source-management
// action the owner / agent invokes directly, NOT a customer-communication send
// (those stay approval-gated). The audit stage still records the action verb +
// the provider as the external entity id (no body, no token).
//
// SCOPE (SR-1): scope is read from ctx.workspaceId (the session/run-bound tenant),
// NEVER a model argument. The model supplies only the provider to disconnect.
//
// No em dashes (CLAUDE.md).

import { z } from 'zod';
import { defineTool, type ToolMetadata } from '@connectai/tool-bus';
import type { ExternalProvider } from '@connectai/database';
import { getQueryPrisma } from '../query/tools/runtime-deps.js';
import { disconnectProvider } from './disconnect.js';

export const disconnectSourceSchema = {
  provider: z.enum([
    "GMAIL",
    "GOOGLE_CALENDAR",
    "GRANOLA",
    "SLACK",
    "NOTION",
    "CALENDLY",
    "LINEAR",
    "GITHUB",
    "INTERCOM",
    "QUICKBOOKS_ONLINE",
    "JIRA",
    "ZOOM",
    "STRIPE",
    "ATTIO",
    "HUBSPOT",
    "DISCORD",
    "MICROSOFT_365",
    "PAPERCLIP",
  ]),
} as const;

export const disconnectSourceToolBody: ToolMetadata = defineTool({
  name: 'disconnect_source',
  kind: 'ACTION',
  requirements: { capability: 'action.write', access: 'WRITE' },
  description:
    "Disconnect a connected source: drop the stored credential, revoke when supported, and stop syncing. The derived company brain is KEPT by default (a separate action would remove it).",
  inputSchema: disconnectSourceSchema,
  audit: {
    // Static by tool metadata contract. The input redactor and entity id carry
    // the concrete provider without mislabeling a multi-provider disconnect.
    externalSystem: null,
    verbInferrer: () => "DELETE",
    // The provider is the external entity the action targets (no token, no PII).
    entityIdInferrer: (output) => {
      const o = (output ?? {}) as Record<string, unknown>;
      const p = o['provider'];
      return typeof p === 'string' ? p : null;
    },
  },
  persistence: {
    input: (input) => {
      const i = (input ?? {}) as Record<string, unknown>;
      const provider = i["provider"];
      return { provider: typeof provider === "string" ? provider : null };
    },
  },
  requiresApproval: false,
  execute: async (input, ctx) => {
    const prisma = getQueryPrisma();
    return disconnectProvider(prisma, {
      workspaceId: ctx.workspaceId,
      provider: (input as { provider: ExternalProvider }).provider,
    });
  },
});
