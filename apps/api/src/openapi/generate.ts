// Emits apps/api/openapi/openapi.json (OpenAPI 3.1) from the shared registry.
// Ported from FairShareEstate functions/src/openapi/generate.ts (re-pathed, ESM).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildOpenApiDocument } from "./registry.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

// src/openapi/generate.ts -> apps/api/openapi/openapi.json
const outputPath = resolve(__dirname, "../../openapi/openapi.json");
mkdirSync(dirname(outputPath), { recursive: true });

const document = buildOpenApiDocument();
writeFileSync(outputPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");

console.log(`OpenAPI spec generated at ${outputPath}`);
