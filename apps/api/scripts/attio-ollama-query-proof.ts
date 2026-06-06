import { runAttioOllamaProof } from "../src/application/services/query/proofs/attio-ollama-proof.js";

async function main(): Promise<void> {
  const proof = await runAttioOllamaProof();
  console.log(JSON.stringify(proof, null, 2));
  if (proof.status !== "passed") process.exit(1);
}

main().catch((cause: unknown) => {
  console.error(cause instanceof Error ? cause.stack : cause);
  process.exit(1);
});
