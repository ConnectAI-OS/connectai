// Local end-to-end verification of the billing loop against the lifted Stripe
// mock + a real API server + the live dev Postgres. Does NOT need Firebase (the
// webhook is authRequired:false) or Ollama. Exercises the acceptance criteria:
//
//   1. a brand-new workspace is NOT entitled;
//   2. createCheckoutSession -> the mock fires a signed checkout.session.completed
//      webhook -> the api verifies the signature (raw body) and syncs ->
//      the workspace becomes entitled (status trialing, ~14d period end);
//   3. exactly one SubscriptionEvent row is recorded (idempotency ledger);
//   4. a bad-signature webhook POST is rejected with 400.
//
// Run: DATABASE_URL=... npx tsx scripts/dev/verify-billing.ts
// (start-local-stack's Postgres, or any pgvector DB with migrations applied).

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

process.env["NODE_ENV"] = process.env["NODE_ENV"] ?? "development";
process.env["DATABASE_URL"] =
  process.env["DATABASE_URL"] ??
  "postgresql://postgres:postgres@127.0.0.1:5432/cobrain_dev";
process.env["STRIPE_SECRET_KEY"] = "sk_test_verify";
process.env["STRIPE_WEBHOOK_SECRET"] = "whsec_verify";
process.env["STRIPE_PRICE_ID"] = "price_verify_200";
process.env["WEB_ORIGIN"] = "http://localhost:5173";
// This script verifies the live paywall (checkout -> webhook -> entitlement), so
// it must run with billing ON even though the kill-switch defaults off.
process.env["BILLING_ENABLED"] = "true";

const API_PORT = 4999;
const ROOT = join(import.meta.dirname, "..", "..");

let pass = 0;
let fail = 0;
function check(label: string, ok: boolean, extra = ""): void {
  if (ok) {
    pass++;
    console.log(`  PASS  ${label}${extra ? ` (${extra})` : ""}`);
  } else {
    fail++;
    console.error(`  FAIL  ${label}${extra ? ` (${extra})` : ""}`);
  }
}

async function waitFor(
  cond: () => Promise<boolean>,
  timeoutMs: number,
  stepMs = 150,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return false;
}

async function main(): Promise<void> {
  const { createPrismaClient, isWorkspaceEntitled } = await import(
    "@connectai/database"
  );
  const { buildServer } = await import("../../apps/api/src/index.js");
  const { createCheckoutSession } = await import(
    "../../apps/api/src/lib/billing/checkout.js"
  );

  const prisma = createPrismaClient(process.env["DATABASE_URL"]);

  // --- Start the Stripe mock, capture its port -> STRIPE_API_BASE -----------
  const mockDir = mkdtempSync(join(tmpdir(), "stripe-mock-"));
  let mock: ChildProcess | null = null;
  const mockPort = await new Promise<number>((resolve, reject) => {
    mock = spawn("node", [join(ROOT, "scripts/test/stripe-mock-server.js")], {
      env: {
        ...process.env,
        STRIPE_MOCK_DIR: mockDir,
        STRIPE_WEBHOOK_URL: `http://127.0.0.1:${API_PORT}/billing/webhook`,
        STRIPE_WEBHOOK_SECRET: process.env["STRIPE_WEBHOOK_SECRET"],
        STRIPE_PRICE_ID: process.env["STRIPE_PRICE_ID"],
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    mock.stdout?.on("data", (d) => {
      const port = parseInt(String(d).trim(), 10);
      if (Number.isFinite(port)) resolve(port);
    });
    mock.on("error", reject);
    setTimeout(() => reject(new Error("mock did not report a port")), 5000);
  });
  process.env["STRIPE_API_BASE"] = `http://127.0.0.1:${mockPort}/v1`;
  console.log(`stripe mock on ${process.env["STRIPE_API_BASE"]}`);

  // --- Start the real API server --------------------------------------------
  const app = buildServer(prisma);
  await app.listen({ port: API_PORT, host: "127.0.0.1" });
  console.log(`api on http://127.0.0.1:${API_PORT}`);

  // --- Seed a brand-new workspace + owner -----------------------------------
  const ws = await prisma.workspace.create({ data: { name: "verify-billing" } });
  await prisma.user.create({
    data: {
      workspaceId: ws.id,
      authSubjectId: `verify-${randomUUID()}`,
      email: "owner@verify.test",
      role: "OWNER",
    },
  });

  try {
    // 1. New workspace is NOT entitled.
    check("new workspace is not entitled", !(await isWorkspaceEntitled(prisma, ws.id)));

    // 2. Checkout -> mock fires signed webhook -> entitlement flips.
    const { url } = await createCheckoutSession(prisma, ws.id);
    check("checkout returns a url", typeof url === "string" && url.length > 0);

    const becameEntitled = await waitFor(
      () => isWorkspaceEntitled(prisma, ws.id),
      8000,
    );
    check("workspace becomes entitled after webhook", becameEntitled);

    const sub = await prisma.subscription.findUnique({ where: { workspaceId: ws.id } });
    check("subscription status is trialing", sub?.status === "trialing", sub?.status ?? "none");
    check("subscription has a stripeCustomerId", !!sub?.stripeCustomerId);
    check("subscription has a period end", !!sub?.currentPeriodEnd);

    // 3. Idempotency ledger: exactly one event recorded, COMPLETED.
    const events = await prisma.subscriptionEvent.findMany({
      where: { workspaceId: ws.id },
      select: { status: true },
    });
    check("exactly one SubscriptionEvent row", events.length === 1, `count=${events.length}`);
    check("the event is COMPLETED", events[0]?.status === "COMPLETED", events[0]?.status ?? "none");

    // 4. Bad signature is rejected.
    const res = await fetch(`http://127.0.0.1:${API_PORT}/billing/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": "t=1,v1=bad" },
      body: JSON.stringify({ id: "evt_bad", type: "checkout.session.completed" }),
    });
    check("bad-signature webhook -> 400", res.status === 400, `status=${res.status}`);
  } finally {
    await prisma.subscriptionEvent.deleteMany({ where: { workspaceId: ws.id } }).catch(() => {});
    await prisma.subscription.deleteMany({ where: { workspaceId: ws.id } }).catch(() => {});
    await prisma.user.deleteMany({ where: { workspaceId: ws.id } }).catch(() => {});
    await prisma.workspace.delete({ where: { id: ws.id } }).catch(() => {});
    await app.close();
    mock?.kill();
    await prisma.$disconnect();
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("verify-billing crashed:", err);
  process.exit(1);
});
