// CON-34 PR2 (CON-51) binding assertion: READ / QUERY / MCP paths must NEVER call the
// license write gate. Reads are never gated in any license state (design §5; state.ts
// "reads: allow" is structural). This is a SOURCE-LEVEL guard: it walks the read-path
// source trees and fails if any file references the write-gate module or its functions.
//
// Why source-level: the strongest proof that a read can't be gated is that the gate is
// not even reachable from the read code. A behavioural test could miss a newly added
// read route; this catches the import the moment it appears.

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const apiSrc = join(here, "..", "..", "src");

// The read-path source trees that must stay gate-free.
const READ_PATHS = [
  join(apiSrc, "routes", "query.ts"),
  join(apiSrc, "routes", "brain.ts"),
  join(apiSrc, "routes", "chats.ts"),
  join(apiSrc, "routes", "insights.ts"),
  join(apiSrc, "routes", "mcp"),
  join(apiSrc, "application", "services", "query"),
];

// Tokens that would indicate a read path is touching the write gate.
// Includes the PR3 licenseGuard hook + its request decoration: a read route must not
// import the hook or branch on request.licenseWrite (reads are never gated, design §5).
const FORBIDDEN = [
  "license-gate",
  "evaluateConnectionCreateLicense",
  "assertLicenseAllowsConnect",
  "license-guard",
  "licenseGuard",
  "licenseWrite",
];

function collectFiles(path: string): string[] {
  let st;
  try {
    st = statSync(path);
  } catch {
    return []; // tolerate a renamed/removed read file; the others still assert
  }
  if (st.isFile()) return path.endsWith(".ts") ? [path] : [];
  return readdirSync(path).flatMap((entry) => collectFiles(join(path, entry)));
}

describe("read paths never reference the license write gate", () => {
  const files = READ_PATHS.flatMap(collectFiles);

  it("collected a non-trivial set of read-path source files", () => {
    expect(files.length).toBeGreaterThan(5);
  });

  for (const token of FORBIDDEN) {
    it(`no read-path file references "${token}"`, () => {
      const offenders = files.filter((f) => readFileSync(f, "utf8").includes(token));
      expect(offenders, `read paths must not import the write gate: ${offenders.join(", ")}`).toEqual([]);
    });
  }
});
