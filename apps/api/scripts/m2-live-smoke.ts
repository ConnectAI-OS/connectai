// M2 LIVE smoke (throwaway script, not part of the test suite).
//
// Exercises the genuine end-to-end query path against the shared m2-pg pgvector
// (port 5433) + a live local Ollama (real embed() via mxbai-embed-large + real
// dispatchLLMCall routing/compose via qwen3.5). Seeds the deterministic brain
// fixture, then runs routeAndAnswer for a semantic, a temporal, a policy, and an
// unanswerable question and prints the routed result (answer + citations +
// freshness + coverage), proving the live shape. The HTTP /query route adds only
// the Firebase auth hook + the controller mapping (both unit/integration covered
// hermetically); this drives the same routeAndAnswer the controller calls.

import { seedBrain } from "../test/fixtures/brain-seed.js";

async function main(): Promise<void> {
  process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
  process.env["NODE_ENV"] = "development";

  const db = await import("@connectai/database");
  const client = db.createPrismaClient(process.env["DATABASE_URL"]);

  // Point the query-tool bodies at this client + the REAL embed() (default
  // embedder) by leaving the runtime-deps default in place; but the bodies read
  // the SINGLETON prisma. Bind the runtime-deps client explicitly to this client
  // so the bus path reads the seeded DB (the embedder default = real embed()).
  const deps = await import("../src/application/services/query/tools/runtime-deps.js");
  deps.__setQueryPrismaForTests(client);

  const tools = await import("../src/application/services/query/tools/index.js");
  tools.registerQueryToolBodies();

  const seeded = await seedBrain(client);
  const { routeAndAnswer } = await import("../src/application/services/query/router.js");

  const ctx = {
    requestId: "smoke",
    actor: { userId: "usr_smoke", workspaceId: seeded.acme.workspaceId },
    now: new Date("2026-06-01T00:00:00Z"),
  };

  const questions = [
    ["semantic", "Is a customer frustrated about logistics?"],
    ["temporal-whats-changed", "What changed with the Initech deal recently?"],
    ["temporal-as-of", "What was the Initech deal stage as of mid April 2026?"],
    ["policy", "What is our refund policy?"],
    ["unanswerable", "What is the airspeed velocity of an unladen swallow?"],
  ] as const;

  for (const [label, q] of questions) {
    const result = await db.runWithWorkspace(ctx.actor.workspaceId, () =>
      routeAndAnswer(ctx, q),
    );
    console.log("\n=== " + label + " :: " + q);
    if (!result.ok) {
      console.log("  ERROR", JSON.stringify(result.error));
      continue;
    }
    const r = result.data;
    console.log("  declined:", r.declined, r.declined ? "reason=" + r.reason : "");
    console.log("  answer:", r.answer.replace(/\s+/g, " ").slice(0, 240));
    console.log("  citations:", r.citations.length, r.citations.map((c) => c.statement.slice(0, 60)));
    console.log("  freshness:", r.freshness.label, "pending=" + r.freshness.pending);
    console.log("  coverage:", JSON.stringify(r.coverage));
  }

  await client.$disconnect();
}

main().catch((e) => {
  console.error("smoke failed:", e);
  process.exit(1);
});
