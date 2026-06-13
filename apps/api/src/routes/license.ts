// CON-34 PR2 (CON-51): the self-host license routes.
//
// GET /license (status) + POST /license/import (offline import). Both authRequired:true
// (operator-authed console actions). These are CONTROL-PLANE routes: they report /
// import license metadata only, never brain data. Neither is a read of brain content,
// and neither gates a write, so the "reads never call the write gate" rule is not
// implicated here (the write gate lives in connection-create, not in this surface).

import type { PrismaClient } from "@connectai/database";
import type { ControllerDefinition } from "../transport/types.js";
import { defineRoute } from "../transport/types.js";
import { GetLicenseStatusSchema, PostLicenseImportSchema } from "../openapi/registry.js";
import { createLicenseController } from "../controllers/license.controller.js";

export function createLicenseRoutes(prisma: PrismaClient): ControllerDefinition {
  const handlers = createLicenseController(prisma);
  return {
    basePath: "/license",
    routes: [
      defineRoute({
        method: "GET",
        path: "",
        summary: "Self-host license state (tier, expiry, grace, limits-vs-usage, banner)",
        tags: ["license"],
        schema: GetLicenseStatusSchema,
        handler: handlers.status,
        options: { authRequired: true },
      }),
      defineRoute({
        method: "POST",
        path: "/import",
        summary: "Import a signed offline license (verify against the bundled trust bundle, persist)",
        tags: ["license"],
        schema: PostLicenseImportSchema,
        handler: handlers.import,
        options: { authRequired: true },
      }),
    ],
  };
}
