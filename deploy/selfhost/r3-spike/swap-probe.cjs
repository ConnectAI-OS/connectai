// CON-128 R3 spike: in-container swap probe. POSTs ONE chat completion to the
// BYO loopback endpoint (http://127.0.0.1:8787/v1/chat/completions, the exact
// URL ConnectAI's byo provider uses) from INSIDE the API container's network
// namespace, and prints which backend LiteLLM served (the response `model`
// field) + the content. Used to demonstrate the Claude -> Ollama -> Claude
// hot-swap unambiguously. Stdlib http only.
const http = require("node:http");
const label = process.argv[2] || "probe";
const body = JSON.stringify({
  model: process.env.BYO_CHAT_MODEL || "claude-sub",
  messages: [{ role: "user", content: "Reply with exactly: SWAP-PROBE" }],
});
const req = http.request(
  {
    host: "127.0.0.1",
    port: 8787,
    path: "/v1/chat/completions",
    method: "POST",
    timeout: 120000,
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + (process.env.BYO_INFERENCE_API_KEY || "sk-spike-master"),
      "content-length": Buffer.byteLength(body),
    },
  },
  (res) => {
    let b = "";
    res.on("data", (d) => (b += d));
    res.on("end", () => {
      try {
        const j = JSON.parse(b);
        const served = j.model || "(none)";
        const content = j.choices && j.choices[0] ? j.choices[0].message.content : JSON.stringify(j).slice(0, 120);
        const backend = served.includes("qwen") || served.includes("ollama") ? "OLLAMA/qwen3.5" : served.includes("claude") ? "CLAUDE (claude -p)" : served;
        console.log(`[${label}] http=${res.statusCode} served_model=${served} backend=${backend} content=${JSON.stringify(content).slice(0, 50)}`);
      } catch (e) {
        console.log(`[${label}] http=${res.statusCode} PARSE_ERR body=${b.slice(0, 160)}`);
      }
    });
  }
);
req.on("error", (e) => console.log(`[${label}] REQ_ERR ${e.code || e.message}`));
req.on("timeout", () => { req.destroy(); console.log(`[${label}] TIMEOUT`); });
req.write(body);
req.end();
