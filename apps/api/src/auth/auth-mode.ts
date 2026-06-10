import type { AuthMode } from "./identity-provider.js";

const MODES: readonly AuthMode[] = ["firebase", "local", "oidc"];

// Narrow an arbitrary string to AuthMode without a cast (ts-3). The membership check IS the proof,
// so the guard return type lets resolveAuthMode return `raw` directly.
function isAuthMode(s: string): s is AuthMode {
  return (MODES as readonly string[]).includes(s);
}

// Resolve the instance auth mode from AUTH_MODE. Default firebase (cloud). An unknown value
// fails fast (a misconfigured self-host instance should not silently fall back to a wrong mode).
export function resolveAuthMode(): AuthMode {
  const raw = process.env["AUTH_MODE"]?.trim();
  if (!raw) return "firebase";
  if (isAuthMode(raw)) return raw;
  throw new Error(`Invalid AUTH_MODE="${raw}" (expected one of: ${MODES.join(", ")})`);
}
