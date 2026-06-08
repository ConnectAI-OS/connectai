// M6 "Connect your assistant", reframed (2026-06-08): OAuth is the hero path. The page is a
// thin composition of four sections. Sections 1-2 are static (always render). Sections 3-4
// each own their fetch + error, so a status-fetch failure degrades only its own card and
// never blanks the page behind a top-level banner. No em dashes (CLAUDE.md).
import { ConnectHero } from "@/features/connect/ConnectHero";
import { ClientSetup } from "@/features/connect/ClientSetup";
import { ConnectedAgents } from "@/features/connect/ConnectedAgents";
import { AdvancedTokens } from "@/features/connect/AdvancedTokens";

export default function ConnectAssistantPage() {
  return (
    <main style={{ maxWidth: "48rem", display: "flex", flexDirection: "column", gap: 24 }}>
      <ConnectHero />
      <ClientSetup />
      <ConnectedAgents />
      <AdvancedTokens />
    </main>
  );
}
