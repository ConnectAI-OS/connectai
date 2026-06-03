// Tool-request submission for the public marketing form. Mirrors FairShareEstate's
// supportTicketApi.ts shape: a thin typed wrapper over apiRequest. The endpoint is
// public (no auth); apiRequest simply sends no Bearer when no token getter resolves
// one. No em dashes (CLAUDE.md).
import { apiRequest } from "@/services/api";

export interface CreateToolRequestInput {
  tool: string;
  url?: string;
  email: string;
}

export async function createToolRequest(
  input: CreateToolRequestInput,
): Promise<{ ok: boolean }> {
  return apiRequest<{ ok: boolean }>("/tool-requests", {
    method: "POST",
    body: input,
  });
}
