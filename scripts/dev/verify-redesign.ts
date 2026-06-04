// verify-redesign: diff the captured authed surfaces (apps/web/e2e/.screens,
// produced by redesign-capture.spec.ts against the running stack with real data)
// against the Claude Design handoff baselines, using the design-comparison MCP's
// pixel-diff core. Prints a per-surface PASS/WARN/FAIL table.
//
// Usage (stack up + COBRAIN_SEED_DEMO=1 + ollama, then):
//   npm run e2e -w @connectai/web -- redesign-capture.spec.ts
//   npx tsx scripts/dev/verify-redesign.ts
//
// This is a report, not a gate (it always exits 0); it tells us how far each
// surface is from the handoff so we can iterate per phase. Answer-text variance
// (ollama wording) and live timestamps inflate the query surface; read the diff
// PNGs in scripts/dev/.redesign-diffs to judge layout vs content.
//
// No em dashes (CLAUDE.md).

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { existsSync, mkdirSync } from "node:fs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO = join(__dirname, "..", "..");
const SCREENS = process.env.REDESIGN_SCREENS_DIR ?? join(REPO, "apps", "web", "e2e", ".screens");
// Clean PNG baselines rendered from the kit prototype (scripts/dev/gen-kit-baselines.cjs).
const BASELINES = join(REPO, "planning", "specs", "ui-redesign-handoff", "reference", "baselines");
const DIFFS = join(__dirname, ".redesign-diffs");
const LIB = "/home/thor/repos/agentic-workflow/design-comparison-mcp/lib.mjs";

// Captured authed surface -> kit baseline.
const PAIRS: ReadonlyArray<{ screen: string; baseline: string }> = [
  { screen: "feed", baseline: "feed.png" },
  { screen: "ask-answer", baseline: "brain-query.png" },
  { screen: "brain", baseline: "brain.png" },
  { screen: "connections", baseline: "connections.png" },
];

function verdict(pct: number): string {
  if (pct < 2) return "PASS";
  if (pct <= 8) return "WARN";
  return "FAIL";
}

async function main() {
  const { compareDesign } = await import(LIB);
  mkdirSync(DIFFS, { recursive: true });

  console.log("\nRedesign verification (impl vs Claude Design handoff)\n" + "=".repeat(56));
  const rows: string[] = [];
  for (const { screen, baseline } of PAIRS) {
    const impl = join(SCREENS, `${screen}.png`);
    const ref = join(BASELINES, baseline);
    if (!existsSync(impl)) {
      rows.push(`  ${screen.padEnd(14)} no capture (run the capture spec first)`);
      continue;
    }
    if (!existsSync(ref)) {
      rows.push(`  ${screen.padEnd(14)} no baseline (${baseline})`);
      continue;
    }
    try {
      const r = compareDesign({
        reference: ref,
        implementation: impl,
        diffOut: join(DIFFS, `diff-${screen}.png`),
        threshold: 0.1,
      });
      rows.push(`  ${screen.padEnd(14)} ${String(r.diffPercent).padStart(7)}%  ${verdict(r.diffPercent)}  -> ${join("scripts/dev/.redesign-diffs", `diff-${screen}.png`)}`);
    } catch (err) {
      rows.push(`  ${screen.padEnd(14)} ERROR ${(err as Error).message}`);
    }
  }
  console.log(rows.join("\n"));
  console.log("=".repeat(56));
  console.log("PASS < 2%  WARN 2-8% (inspect diff PNG)  FAIL > 8%\n");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
