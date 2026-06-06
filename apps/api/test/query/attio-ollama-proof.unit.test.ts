import { describe, expect, it } from "vitest";
import {
  buildAttioProofCases,
  deterministicSemanticSearch,
  validateProofAnswer,
} from "../../src/application/services/query/proofs/attio-ollama-proof.js";

describe("Attio Ollama proof fixture", () => {
  it("retrieves Attio-only CRM evidence for the Attio proof", () => {
    const proofCase = buildAttioProofCases().find((item) => item.id === "attio-only");
    expect(proofCase).toBeDefined();
    const retrieved = deterministicSemanticSearch(proofCase!);

    expect(retrieved.map((item) => item.provider)).toEqual(["ATTIO"]);
    expect(retrieved.map((item) => item.id)).toContain("ATTIO-CRM-1");
  });

  it("retrieves Attio plus existing mocked providers for the mixed-source proof", () => {
    const proofCase = buildAttioProofCases().find((item) => item.id === "attio-mixed-source");
    expect(proofCase).toBeDefined();
    const retrieved = deterministicSemanticSearch(proofCase!);
    const providers = new Set(retrieved.map((item) => item.provider));

    expect(providers.has("ATTIO")).toBe(true);
    expect(providers.has("GMAIL") || providers.has("GOOGLE_CALENDAR")).toBe(true);
    expect(retrieved.map((item) => item.id)).toEqual(
      expect.arrayContaining(["ATTIO-CRM-1", "GMAIL-OFFSITE-1"]),
    );
  });

  it("requires Ollama answers to cite both required mixed-source ids", () => {
    const proofCase = buildAttioProofCases().find((item) => item.id === "attio-mixed-source");
    expect(proofCase).toBeDefined();
    const retrieved = deterministicSemanticSearch(proofCase!);

    expect(
      validateProofAnswer(proofCase!, retrieved, {
        answer: "Attio and Gmail provide the needed context.",
        citations: ["ATTIO-CRM-1", "GMAIL-OFFSITE-1"],
      }),
    ).toEqual([]);

    expect(
      validateProofAnswer(proofCase!, retrieved, {
        answer: "Only Attio is cited.",
        citations: ["ATTIO-CRM-1"],
      }),
    ).toContain("required evidence not cited: GMAIL-OFFSITE-1");
  });
});
