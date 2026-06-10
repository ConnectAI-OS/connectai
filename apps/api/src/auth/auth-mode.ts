import type { AuthMode } from "./identity-provider.js";

const MODES: readonly AuthMode[] = ["firebase", "local", "oidc"];

// Resolve the instance auth mode from AUTH_MODE. Default firebase (cloud). An unknown value
// fails fast (a misconfigured self-host instance should not silently fall back to a wrong mode).
export function resolveAuthMode(): AuthMode {
  const raw = process.env["AUTH_MODE"]?.trim();
  if (!raw) return "firebase";
  if ((MODES as readonly string[]).includes(raw)) return raw as AuthMode;
  throw new Error(`Invalid AUTH_MODE="${raw}" (expected one of: ${MODES.join(", ")})`);
}
