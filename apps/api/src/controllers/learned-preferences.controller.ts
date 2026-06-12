// Learned-preferences controller (CON-29). GET /insights/learned-preferences ->
// the owner-facing learned-preferences VIEW that surfaces the learning loop in
// apps/web: one row per learned email-reply preference (the derived statement +
// when it was learned) plus a note about the most recent edit ConnectAI learned
// from. It is the READ companion to the proposals list's `personalizedBy` chip.
//
// Kept in its own controller (not folded into insights.controller.ts) so the
// learning-surface read stays decoupled from the draft-from-insight write path.
//
// TENANCY (SR-1): workspaceId is the session-bound tenant the auth hook resolved,
// never input. The application read carries an explicit workspaceId predicate.
//
// PRIVACY (BINDING, database.md): returns DERIVED text only (preference statements,
// short labels, the owner's own learned sign-off, structured edit lengths). No raw
// provider body ever crosses to the SPA.

import type { PrismaClient } from '@connectai/database';
import type { ApiRequest, ApiResponse } from '../transport/types.js';
import type { GetLearnedPreferencesSchema } from '../openapi/registry.js';
import { loadLearnedPreferenceCards } from '../application/learning/learned-preference-view.js';

export function createLearnedPreferencesController(prisma: PrismaClient) {
  return {
    async list(
      req: ApiRequest<GetLearnedPreferencesSchema>,
    ): Promise<ApiResponse<GetLearnedPreferencesSchema>> {
      const view = await loadLearnedPreferenceCards(prisma, req.workspaceId);
      return {
        ok: true,
        data: {
          preferences: view.preferences.map((p) => ({
            key: p.key,
            label: p.label,
            statement: p.statement,
            learnedAt: p.learnedAt,
            value: p.value,
          })),
          lastEdit: view.lastEdit
            ? {
                learnedAt: view.lastEdit.learnedAt,
                shorter: view.lastEdit.shorter,
                baseLength: view.lastEdit.baseLength,
                editedLength: view.lastEdit.editedLength,
              }
            : null,
        },
      };
    },
  };
}
