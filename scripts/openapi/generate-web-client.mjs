#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const checkMode = process.argv.includes("--check");

const repoRoot = resolve(new URL("..", import.meta.url).pathname, "..");
const specPath = resolve(repoRoot, "apps/api/openapi/openapi.json");

// The generator emits BYTE-IDENTICAL clients into every consuming app. Both
// frontends use the same `@/services/api` alias and the same apiRequest wrapper
// contract, so one output serves both. Add an app's services/generated dir here
// to give it a generated client. apps/web is the cloud SPA; apps/selfhost-console
// is the standalone self-host operator console (ADR-1). No em dashes (CLAUDE.md).
const TARGET_APPS = [
  "apps/web/src/services/generated",
  "apps/selfhost-console/src/services/generated",
];
const targets = TARGET_APPS.map((dir) => ({
  typesPath: resolve(repoRoot, dir, "api-types.ts"),
  clientPath: resolve(repoRoot, dir, "api-client.ts"),
}));

const spec = JSON.parse(readFileSync(specPath, "utf8"));
const schemas = spec?.components?.schemas ?? {};
const schemaNames = Object.keys(schemas);

function refName(ref) {
  return String(ref).split("/").pop();
}

function isNullSchema(schema) {
  return schema && schema.type === "null";
}

function schemaToTs(schema) {
  if (!schema) return "unknown";

  if (schema.$ref) return refName(schema.$ref);

  if (Array.isArray(schema.type)) {
    return schema.type
      .map((item) => schemaToTs({ ...schema, type: item }))
      .filter((value, index, all) => all.indexOf(value) === index)
      .join(" | ");
  }

  if (Array.isArray(schema.enum)) {
    return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  }

  if (schema.allOf) {
    return schema.allOf.map((item) => schemaToTs(item)).join(" & ");
  }

  if (schema.oneOf) {
    return schema.oneOf
      .map((item) => (isNullSchema(item) ? "null" : schemaToTs(item)))
      .join(" | ");
  }

  if (schema.anyOf) {
    return schema.anyOf.map((item) => schemaToTs(item)).join(" | ");
  }

  if (schema.type === "object") {
    const props = schema.properties || {};
    const required = new Set(schema.required || []);
    const entries = Object.entries(props).map(([name, value]) => {
      const optional = required.has(name) ? "" : "?";
      return `${JSON.stringify(name)}${optional}: ${schemaToTs(value)};`;
    });
    const additional = schema.additionalProperties
      ? `[key: string]: ${schemaToTs(schema.additionalProperties)};`
      : "";
    return `{ ${entries.join(" ")} ${additional}`.trim() + " }";
  }

  if (schema.type === "array") {
    return `${schemaToTs(schema.items)}[]`;
  }

  if (schema.type === "string") return "string";
  if (schema.type === "number" || schema.type === "integer") return "number";
  if (schema.type === "boolean") return "boolean";
  if (schema.type === "null") return "null";

  return "unknown";
}

function pickSuccessResponse(operation) {
  const responses = operation.responses || {};
  const successCode = Object.keys(responses)
    .filter((code) => /^2\d\d$/.test(code))
    .sort()[0];
  if (!successCode) return null;
  return responses[successCode];
}

function extractDataType(operation) {
  const response = pickSuccessResponse(operation);
  const schema = response?.content?.["application/json"]?.schema;
  if (!schema) return "unknown";

  if (schema.$ref && schemas[refName(schema.$ref)]) {
    return refName(schema.$ref);
  }

  const dataSchema = schema.properties?.data;
  if (dataSchema) return schemaToTs(dataSchema);

  return schemaToTs(schema);
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function qualifyWithApiTypes(typeExpr) {
  let qualified = typeExpr;
  for (const schemaName of schemaNames) {
    const pattern = new RegExp(`\\b${escapeRegex(schemaName)}\\b`, "g");
    qualified = qualified.replace(pattern, `ApiTypes.${schemaName}`);
  }
  return qualified;
}

function extractBodyType(operation) {
  const bodySchema = operation.requestBody?.content?.["application/json"]?.schema;
  if (!bodySchema) return null;
  return schemaToTs(bodySchema);
}

function normalizeParameter(param) {
  return {
    name: param.name,
    in: param.in,
    required: Boolean(param.required),
    schema: param.schema || {}
  };
}

function collectParameters(pathItem, operation) {
  const pathParams = Array.isArray(pathItem?.parameters) ? pathItem.parameters : [];
  const opParams = Array.isArray(operation?.parameters) ? operation.parameters : [];
  const merged = [...pathParams, ...opParams]
    .filter((param) => param && typeof param === "object" && !param.$ref)
    .map((param) => normalizeParameter(param));

  const deduped = new Map();
  for (const param of merged) {
    deduped.set(`${param.in}:${param.name}`, param);
  }

  return [...deduped.values()];
}

function extractPathParams(path, parameters) {
  const orderedPathNames = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
  const byName = new Map(
    parameters
      .filter((item) => item.in === "path")
      .map((item) => [item.name, item])
  );

  const ordered = orderedPathNames.map((name) => {
    return (
      byName.get(name) || {
        name,
        in: "path",
        required: true,
        schema: { type: "string" }
      }
    );
  });

  const additional = parameters.filter(
    (item) => item.in === "path" && !orderedPathNames.includes(item.name)
  );

  return [...ordered, ...additional];
}

function extractQueryParams(parameters) {
  return parameters.filter((item) => item.in === "query");
}

function parameterType(param) {
  return schemaToTs(param.schema || {});
}

function toTemplatePath(path) {
  return path.replace(/\{([^}]+)\}/g, "${params.$1}");
}

const typeLines = [
  "/* eslint-disable */",
  "// GENERATED by scripts/openapi/generate-web-client.mjs - do not hand-edit. Regenerate with `npm run openapi`.",
  ""
];

for (const [name, schema] of Object.entries(schemas)) {
  typeLines.push(`export type ${name} = ${schemaToTs(schema)};`);
  if (Array.isArray(schema.enum)) {
    const values = schema.enum.map((v) => JSON.stringify(v)).join(", ");
    typeLines.push(`export const ${name}Values = [${values}] as const;`);
  }
  typeLines.push("");
}

const clientLines = [
  "/* eslint-disable */",
  "// GENERATED by scripts/openapi/generate-web-client.mjs - do not hand-edit. Regenerate with `npm run openapi`.",
  "",
  'import { apiRequest } from "@/services/api";',
  'import type * as ApiTypes from "./api-types";',
  "",
  "export type ApiCallOptions = {",
  "  signal?: AbortSignal;",
  "};",
  ""
];

let skippedOperations = 0;

for (const [path, pathItem] of Object.entries(spec.paths || {})) {
  for (const [method, operation] of Object.entries(pathItem)) {
    const op = operation;
    const operationId = op.operationId;
    if (!operationId) {
      console.warn(
        `WARN: skipping ${method.toUpperCase()} ${path} - no operationId; this route will not be in the generated client.`
      );
      skippedOperations += 1;
      continue;
    }

    const parameters = collectParameters(pathItem, op);
    const pathParams = extractPathParams(path, parameters);
    const queryParams = extractQueryParams(parameters);
    const allParams = [...pathParams, ...queryParams];
    const paramsType =
      allParams.length > 0
        ? `{ ${allParams
            .map((param) => {
              const optional = param.required ? "" : "?";
              return `${param.name}${optional}: ${parameterType(param)}`;
            })
            .join("; ")} }`
        : null;

    const bodyTypeRaw = extractBodyType(op);
    const dataTypeRaw = extractDataType(op);
    const bodyType = bodyTypeRaw ? qualifyWithApiTypes(bodyTypeRaw) : null;
    const dataType = qualifyWithApiTypes(dataTypeRaw);
    const authRequired = Array.isArray(op.security) ? "true" : "false";
    const methodUpper = method.toUpperCase();
    const templatePath = toTemplatePath(path);

    const args = [];
    if (paramsType) {
      if (pathParams.length === 0) {
        args.push(`params: ${paramsType} = {}`);
      } else {
        args.push(`params: ${paramsType}`);
      }
    }
    if (bodyType) args.push(`body: ${bodyType}`);
    args.push("options: ApiCallOptions = {}");

    clientLines.push(
      `export async function ${operationId}(${args.join(", ")}): Promise<${dataType}> {`
    );
    if (queryParams.length > 0) {
      clientLines.push("  const query = new URLSearchParams();");
      for (const param of queryParams) {
        const accessor = `params[${JSON.stringify(param.name)}]`;
        const isArrayParam = param.schema?.type === "array";
        if (isArrayParam) {
          clientLines.push(`  if (Array.isArray(${accessor})) {`);
          clientLines.push(`    for (const item of ${accessor}) {`);
          clientLines.push(
            `      query.append(${JSON.stringify(param.name)}, String(item));`
          );
          clientLines.push("    }");
          clientLines.push("  }");
        } else {
          clientLines.push(`  if (${accessor} !== undefined) {`);
          clientLines.push(
            `    query.set(${JSON.stringify(param.name)}, String(${accessor}));`
          );
          clientLines.push("  }");
        }
      }
      clientLines.push(
        `  const requestPath = query.size > 0 ? \`${templatePath}\` + "?" + query.toString() : \`${templatePath}\`;`
      );
      clientLines.push(`  return apiRequest<${dataType}>(requestPath, {`);
    } else {
      clientLines.push(`  return apiRequest<${dataType}>(\`${templatePath}\`, {`);
    }
    clientLines.push(`    method: "${methodUpper}",`);
    if (bodyType) {
      clientLines.push("    body,");
    }
    clientLines.push(`    authRequired: ${authRequired},`);
    clientLines.push("    signal: options.signal");
    clientLines.push("  });");
    clientLines.push("}");
    clientLines.push("");
  }
}

const typesContent = `${typeLines.join("\n")}\n`;
const clientContent = `${clientLines.join("\n")}\n`;

function readIfExists(filePath) {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

if (checkMode) {
  const checks = targets.flatMap(({ typesPath, clientPath }) => [
    { label: "api-types.ts", path: typesPath, expected: typesContent },
    { label: "api-client.ts", path: clientPath, expected: clientContent }
  ]);

  let stale = false;
  for (const { label, path, expected } of checks) {
    const actual = readIfExists(path);
    if (actual !== expected) {
      stale = true;
      console.error(
        `client is stale: ${label} (${path}) does not match the spec. Run \`npm run openapi\` and commit the result.`
      );
    }
  }

  if (skippedOperations > 0) {
    stale = true;
    console.error(
      `client is stale: ${skippedOperations} operation(s) were skipped for missing operationId (see warnings above); add operationIds and run \`npm run openapi\`.`
    );
  }

  if (stale) {
    process.exit(1);
  }

  console.log("OK: generated clients are in sync with the spec.");
} else {
  for (const { typesPath, clientPath } of targets) {
    mkdirSync(dirname(typesPath), { recursive: true });
    writeFileSync(typesPath, typesContent, "utf8");
    writeFileSync(clientPath, clientContent, "utf8");

    console.log(`Generated ${typesPath}`);
    console.log(`Generated ${clientPath}`);
  }
}
