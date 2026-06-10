// Test render helper (M5b): wrap a component in the MUI ThemeProvider + a
// MemoryRouter so theme tokens resolve and <Link>/<RouterLink> work. No em dashes
// (CLAUDE.md).
import type { ReactElement } from "react";
import { render, type RenderResult } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import { MemoryRouter } from "react-router-dom";

import theme from "@/theme";
import { RuntimeConfigValueProvider } from "@/context/RuntimeConfigContext";
import type { RuntimeConfig } from "@/services/generated/api-types";

// Default to the cloud Firebase mode so existing tests (which assert the
// Firebase login surface) are unaffected. Pass `config: { authMode: "local" }`
// to render a component under the self-host path.
const FIREBASE_CONFIG: RuntimeConfig = {
  authMode: "firebase",
  publicBaseUrl: "",
  inferenceMode: "hosted",
};

export function renderWithProviders(
  ui: ReactElement,
  options: { config?: Partial<RuntimeConfig> } = {},
): RenderResult {
  const config: RuntimeConfig = { ...FIREBASE_CONFIG, ...options.config };
  return render(
    <ThemeProvider theme={theme}>
      <RuntimeConfigValueProvider config={config}>
        <MemoryRouter>{ui}</MemoryRouter>
      </RuntimeConfigValueProvider>
    </ThemeProvider>,
  );
}

// A render-payload privacy assertion (mirrors M1's assertNoForbiddenDurableFields
// as a SPA render guard): scan the rendered DOM text for any forbidden raw field
// the caller supplies (a raw subject / body / display name / email address).
// Throws on a leak so a component test fails with a precise message.
const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/;

export function assertNoForbiddenFieldInDom(
  container: HTMLElement,
  forbidden: { subjects?: string[]; bodies?: string[]; names?: string[]; addresses?: string[] } = {},
): void {
  const text = container.textContent ?? "";
  for (const s of [...(forbidden.subjects ?? []), ...(forbidden.bodies ?? []), ...(forbidden.names ?? [])]) {
    if (s && text.includes(s)) {
      throw new Error(`FORBIDDEN raw field rendered in the SPA: "${s.slice(0, 40)}..."`);
    }
  }
  for (const a of forbidden.addresses ?? []) {
    if (a && text.includes(a)) {
      throw new Error(`FORBIDDEN email address rendered in the SPA: "${a}"`);
    }
  }
  // No address may appear anywhere in a rendered derived surface.
  const match = EMAIL_RE.exec(text);
  if (match) {
    throw new Error(`FORBIDDEN email address pattern rendered in the SPA: "${match[0]}"`);
  }
}
