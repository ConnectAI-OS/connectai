// Emits apps/api/openapi/openapi.json (OpenAPI 3.1) from the shared registry.
// Ported from FairShareEstate functions/src/openapi/generate.ts (re-pathed, ESM).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildOpenApiDocument } from "./registry.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

const checkMode = process.argv.includes("--check");

// src/openapi/generate.ts -> apps/api/openapi/openapi.json
const outputPath = resolve(__dirname, "../../openapi/openapi.json");

const document = buildOpenApiDocument();
const content = `${JSON.stringify(document, null, 2)}\n`;

if (checkMode) {
  let actual: string | null = null;
  try {
    actual = readFileSync(outputPath, "utf8");
  } catch {
    actual = null;
  }

  if (actual !== content) {
    console.error(
      `OpenAPI spec is stale: ${outputPath} does not match the registry. Run \`npm run openapi\` and commit the result.`
    );
    process.exit(1);
  }

  console.log("OK: OpenAPI spec is in sync with the registry.");
} else {
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, content, "utf8");

  console.log(`OpenAPI spec generated at ${outputPath}`);
}
