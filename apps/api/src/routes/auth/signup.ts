// POST /auth/signup. Provisions application state for a fresh Firebase identity: a Workspace
// plus an OWNER User. Pattern-matched to session.ts (raw Fastify route on the instance,
// config.authRequired:false, zod body validation, reusing ERROR_CODE / ERROR_MESSAGE / STATUS).
// Lifted-adapted from the crew-workforce Stafr provisionWorkspace server action (verify token,
// idempotent check by firebase uid, email-collision guard, atomic create), severed from Next.js.
//
// Body { idToken, workspaceName? }. verifyIdToken -> { uid, email, name }. Idempotent: a second
// call for an already-provisioned uid is a no-op success (re-signup, or Google on an existing
// identity). Defensive email-collision guard: a different uid claiming an already-registered
// email is a 409 (Firebase can collide email across providers). Create is atomic in a transaction.
//
// This route does NOT set the __session cookie (that stays POST /auth/session) and does NOT
// create a Subscription. authRequired:false:
// the identity is established in Firebase, but no User row exists yet, so the onRequest auth hook
// would 401 it. Privacy: the only durable values are Workspace.name and User.email plus the
// opaque authSubjectId, which is owner account-identity, outside the forbidden-fields scope.

import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@connectai/database";
import { z } from "zod";
import { getFirebaseAuth } from "../../lib/firebase-admin.js";
import { resolveAuthMode } from "../../auth/auth-mode.js";
import { ERROR_CODE, ERROR_MESSAGE, STATUS } from "../../constants.js";

const SignupBodySchema = z.object({
  idToken: z.string().min(1),
  workspaceName: z.string().trim().max(120).optional(),
});

const DEFAULT_WORKSPACE_NAME = "My workspace";

// Workspace name resolution: a trimmed non-empty workspaceName wins; otherwise derive from the
// email local-part (best-effort, "jane@acme.com" -> "Jane", capitalized); otherwise the default.
function resolveWorkspaceName(workspaceName: string | undefined, email: string): string {
  const trimmed = workspaceName?.trim();
  if (trimmed) return trimmed;

  const localPart = email.split("@")[0]?.trim();
  if (localPart) {
    // Clamp to the same 120-char bound zod enforces on an explicit workspaceName,
    // so a pathological email local-part cannot produce an over-long name.
    return (localPart.charAt(0).toUpperCase() + localPart.slice(1)).slice(0, 120);
  }

  return DEFAULT_WORKSPACE_NAME;
}

// Duck-typed Prisma unique-constraint (P2002) detection, mirroring
// insights.controller.ts: the PrismaClientKnownRequestError carries a string
// `code` field, so we avoid importing the error class.
function isUniqueViolation(e: unknown): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    "code" in e &&
    (e as { code?: unknown }).code === "P2002"
  );
}

export function registerSignupRoute(app: FastifyInstance, prisma: PrismaClient): void {
  app.route({
    method: "POST",
    url: "/auth/signup",
    config: { authRequired: false },
    handler: async (request, reply) => {
      // Firebase-only: self-host (local/oidc) provisioning is the bootstrap path (S2's gated
      // createLocalAdmin), not public Firebase signup, so this route is disabled (404) outside
      // firebase mode. The firebase code path below is left byte-identical. Guarded first, before
      // any body parse, so the disabled route reveals nothing.
      if (resolveAuthMode() !== "firebase") {
        return reply.code(STATUS.notFound).send({
          ok: false,
          error: { code: ERROR_CODE.notFound, message: ERROR_MESSAGE.notFound },
        });
      }

      const parsed = SignupBodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(STATUS.badRequest).send({
          ok: false,
          error: {
            code: ERROR_CODE.validationFailed,
            message: ERROR_MESSAGE.validationFailed,
            details: parsed.error.issues.map((i) => ({
              path: i.path.join("."),
              message: i.message,
            })),
          },
        });
      }

      const { idToken, workspaceName } = parsed.data;

      let uid: string;
      let email: string;
      try {
        const decoded = await getFirebaseAuth().verifyIdToken(idToken);
        uid = decoded.uid;
        email = decoded.email ?? "";
      } catch {
        return reply.code(STATUS.unauthorized).send({
          ok: false,
          error: {
            code: ERROR_CODE.unauthorized,
            message: ERROR_MESSAGE.unauthorized,
          },
        });
      }

      // Idempotent guard: an already-provisioned identity is a no-op success, never an error.
      const existing = await prisma.user.findUnique({ where: { authSubjectId: uid } });
      if (existing) {
        return reply.code(STATUS.ok).send({ ok: true, data: { ok: true } });
      }

      // Email-collision guard (User.email is NOT unique, so findFirst). A row holding this email
      // under a DIFFERENT authSubjectId is a conflict; same uid was already handled above.
      // The friendlier user-facing message is an intentional override of ERROR_MESSAGE.conflict.
      if (email) {
        const emailOwner = await prisma.user.findFirst({ where: { email } });
        if (emailOwner && emailOwner.authSubjectId !== uid) {
          return reply.code(STATUS.conflict).send({
            ok: false,
            error: {
              code: ERROR_CODE.conflict,
              message: "This email is already registered. Please sign in.",
            },
          });
        }
      }

      // Atomic create: Workspace { name } then User { workspaceId, authSubjectId, email, OWNER }.
      // The idempotency findUnique above runs OUTSIDE this transaction, so a concurrent
      // double-submit for the same uid can race past it and both reach create. The unique
      // constraint on User.authSubjectId then makes the loser throw P2002. Recover instead of
      // 500ing: re-read the now-present row and return the idempotent success, else 409.
      const name = resolveWorkspaceName(workspaceName, email);
      try {
        await prisma.$transaction(async (tx) => {
          const workspace = await tx.workspace.create({ data: { name } });
          await tx.user.create({
            data: {
              workspaceId: workspace.id,
              authSubjectId: uid,
              email,
              role: "OWNER",
            },
          });
        });
      } catch (e) {
        if (isUniqueViolation(e)) {
          // Lost the race: the conflicting row already exists. If it is THIS uid (the
          // expected double-submit case) the provision is effectively done: return the
          // idempotent success. Otherwise the collision was on email: surface the 409.
          const winner = await prisma.user.findUnique({ where: { authSubjectId: uid } });
          if (winner) {
            return reply.code(STATUS.ok).send({ ok: true, data: { ok: true } });
          }
          // The friendlier user-facing message is an intentional override of ERROR_MESSAGE.conflict.
          return reply.code(STATUS.conflict).send({
            ok: false,
            error: {
              code: ERROR_CODE.conflict,
              message: "This email is already registered. Please sign in.",
            },
          });
        }
        throw e;
      }

      return reply.code(STATUS.ok).send({ ok: true, data: { ok: true } });
    },
  });
}
