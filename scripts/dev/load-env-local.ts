// Side-effecting env loader for the dev scripts. IMPORT THIS FIRST, before any
// module that reads process.env at import time (notably @connectai/database, whose
// prisma singleton resolves datasource env("DATABASE_URL") with no fallback).
//
// ESM evaluates imports top-to-bottom, so a script that does:
//   import "./load-env-local.js";
//   import { prisma } from "@connectai/database";
// is guaranteed to have these env vars populated before prisma is constructed.
//
// Parsing mirrors start-local-stack.sh's load_env_if_present: KEY=VALUE lines,
// blanks/comments ignored, surrounding single/double quotes stripped. Existing
// process.env values WIN (so an explicit override on the command line is not
// clobbered). No em dashes (CLAUDE.md).

import { readFileSync } from "node:fs";
import { resolve as resolvePath, dirname } from "node:path";
import { fileURLToPath } from "node:url";

function parseEnvLocal(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue; // no key, or a leading-`=` malformed line
    const key = line.slice(0, eq).trim();
    if (key === "") continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Load .env.local from the repo root into process.env (existing values win).
 * Returns the resolved path that was loaded, or null if the file was absent.
 */
export function loadEnvLocal(): string | null {
  // This module lives at <root>/scripts/dev/, so the repo root is two up.
  const here = dirname(fileURLToPath(import.meta.url));
  const envPath = resolvePath(here, "..", "..", ".env.local");
  let text: string;
  try {
    text = readFileSync(envPath, "utf8");
  } catch {
    return null;
  }
  const parsed = parseEnvLocal(text);
  for (const [k, v] of Object.entries(parsed)) {
    if (process.env[k] === undefined) {
      process.env[k] = v;
    }
  }
  return envPath;
}

// Run on import (side effect): populate env before any later import reads it.
const _loadedFrom = loadEnvLocal();

/**
 * Assert a required env var is set after the .env.local load, throwing a clear,
 * actionable error otherwise.
 */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(
      `${name} is not set. It must come from the environment or .env.local` +
        (_loadedFrom
          ? ` (loaded ${_loadedFrom}, but ${name} was not present there).`
          : ` (.env.local was not found; copy .env.local.example and fill it in).`),
    );
  }
  return value;
}
