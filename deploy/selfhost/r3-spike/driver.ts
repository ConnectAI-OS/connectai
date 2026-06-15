// CON-128 R3 spike driver: exercise the REAL @connectai/inference chokepoints
// (dispatchLLMCall + embed) through the BYO provider, from INSIDE a
// --network host container, against the host-loopback LiteLLM proxy.
//
// This is the faithful end-to-end seam: byo.ts (loopback-http validation +
// provider construction) -> @ai-sdk/openai-compatible -> LiteLLM -> claude -p
// bridge (chat) / Ollama mxbai (embed). Run with COBRAIN_DEPLOYMENT_MODE=selfhost
// + COBRAIN_INFERENCE_PROVIDER=byo so the billed gateway is fail-closed.
//
// Env (set by run-driver.sh): SPIKE_WS (a real workspace id for the budget gate),
// SPIKE_MODE = chat | exhaustion-probe (default chat).

import {
  dispatchLLMCall,
  embed,
  resolveDefaultModel,
  resolveDefaultEmbeddingModel,
  ERROR_SELF_HOST_GATEWAY_FORBIDDEN,
} from "@connectai/inference";

const WS = process.env["SPIKE_WS"] ?? "wsp_poc_paperclip";

function line(label: string, value: unknown) {
  console.log(`[driver] ${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
}

async function main() {
  // ---- Routing proof: in byo mode the default resolvers MUST return BYO,
  // never the billed GATEWAY.
  const chatModel = resolveDefaultModel();
  const embedModel = resolveDefaultEmbeddingModel();
  line("resolved.chat", `${chatModel.provider} / ${chatModel.modelId}`);
  line("resolved.embed", `${embedModel.provider} / ${embedModel.modelId} (dim ${embedModel.dimensions})`);

  // ---- (1) CHAT through the real chokepoint -> BYO -> LiteLLM -> claude -p.
  const chat = await dispatchLLMCall({
    workspaceId: WS,
    system: "You are terse. Answer with ONLY the requested token.",
    messages: [{ role: "user", content: "Reply with exactly: DISPATCH-CLAUDE-OK" }],
    kind: "query",
    maxTokens: 64,
  });
  if (chat.ok) {
    line("CHAT.ok finalText", chat.data.finalText.trim());
  } else {
    line("CHAT.ERR", chat.error);
  }

  // ---- (2) EMBED through the real chokepoint -> BYO -> LiteLLM -> Ollama mxbai.
  const emb = await embed({
    workspaceId: WS,
    texts: ["governed-raw company brain chunk: Q3 revenue was up 12%"],
    kind: "embedding",
  });
  if (emb.ok) {
    line("EMBED.ok", `dim=${emb.data.dimensions} model=${emb.data.model} vlen=${emb.data.vectors[0]?.length}`);
  } else {
    line("EMBED.ERR", emb.error);
  }

  // ---- (4) GATEWAY FAIL-CLOSED: a GATEWAY model override must be refused in
  // self-host mode (proves no ConnectAI-billed path is reachable).
  const gw = await dispatchLLMCall({
    workspaceId: WS,
    model: "CLAUDE_SONNET_4_6", // a GATEWAY-provider catalog entry
    system: "x",
    messages: [{ role: "user", content: "should never run" }],
    kind: "query",
    maxTokens: 8,
  });
  if (!gw.ok && gw.error.code === ERROR_SELF_HOST_GATEWAY_FORBIDDEN) {
    line("GATEWAY.fail-closed", `OK refused with ${gw.error.code} (statusHint ${gw.error.statusHint})`);
  } else {
    line("GATEWAY.UNEXPECTED", gw.ok ? "gateway call SUCCEEDED (BAD)" : gw.error);
  }

  console.log("[driver] done");
}

main().catch((e) => {
  console.error("[driver] FATAL", e);
  process.exit(1);
});
