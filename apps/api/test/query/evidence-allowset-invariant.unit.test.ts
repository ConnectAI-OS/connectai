// Unit (S2): the evidence-set / citation-allow-set invariant (arch-review regression guard).
//
// In the compose-grounded path the model SEES `evidence` (the joined per-step formatEvidenceBlock
// strings) and the deterministic faithfulness gate validates the model's cited ids against the
// allow-set `returnedIds` (the ids of dedupeCitations over the accumulated citations). The invariant:
// every id that appears in the evidence the model sees is a MEMBER of the allow-set, so a real cited
// id can NEVER be (wrongly) rejected as unbacked (no FALSE decline); and the converse, a FABRICATED id
// (not present in evidence / allow-set) is still rejected by the gate (no hallucinated citation).
//
// This is the property the S2 post-expand evidence-byte budget must not break: the budget caps the
// passages UPSTREAM in recall (before they split into citations vs evidence), so evidence and the
// allow-set still derive from the SAME surviving passages, and the invariant holds by construction.
import { describe, it, expect } from "vitest";
import {
  __formatEvidenceBlock_FOR_TESTS as formatEvidenceBlock,
  __faithfulnessOk_FOR_TESTS as faithfulnessOk,
  __dedupeCitations_FOR_TESTS as dedupeCitations,
} from "../../src/application/services/query/router.js";

type Cite = { id: string; statement: string; breadcrumb: unknown; occurredAt?: string };
function c(id: string, statement: string): Cite {
  return { id, statement, breadcrumb: { provider: "GMAIL", externalId: id, permalink: `https://x/${id}` } };
}

const idsIn = (s: string): Set<string> =>
  new Set(Array.from(s.matchAll(/\[([A-Za-z0-9_:.-]+)\]/g), (m) => m[1] as string));

describe("evidence-set / citation-allow-set invariant (S2)", () => {
  // Two steps with an overlapping id (the loop accumulates per-step evidence + citations; dedupe
  // collapses the overlap into the allow-set).
  const step1 = [c("fct_1", "Alpha shipped on Monday."), c("fct_2", "Bravo is blocked.")];
  const step2 = [c("fct_2", "Bravo is blocked."), c("chk_3", "Charlie was reviewed.")];
  const evidence = [formatEvidenceBlock(step1), formatEvidenceBlock(step2)].join("\n");
  const allowSet = new Set(dedupeCitations([...step1, ...step2]).map((x) => x.id));

  it("every id the compose model SEES in evidence is a member of the allow-set (no FALSE decline)", () => {
    const evidenceIds = idsIn(evidence);
    expect(evidenceIds.size).toBeGreaterThan(0);
    for (const id of evidenceIds) {
      expect(allowSet.has(id)).toBe(true);
    }
    // And the allow-set covers exactly the distinct evidence ids (no allow-set id is hidden from the
    // model, and no shown id is outside the allow-set): the sets are equal.
    expect([...allowSet].sort()).toEqual([...evidenceIds].sort());
  });

  it("the faithfulness gate ACCEPTS an answer that cites only allow-set ids", () => {
    const answer = "Alpha shipped on Monday [fct_1] and Charlie was reviewed [chk_3].";
    const res = faithfulnessOk(answer, allowSet);
    expect(res.ok).toBe(true);
    expect(res.citedIds.sort()).toEqual(["chk_3", "fct_1"]);
  });

  it("the faithfulness gate REJECTS an answer that cites a fabricated id not in the allow-set", () => {
    const answer = "Delta will launch next week [fct_999].";
    expect(faithfulnessOk(answer, allowSet).ok).toBe(false);
  });

  it("an answer that cites NOTHING is rejected (unbacked claim)", () => {
    expect(faithfulnessOk("Everything is fine.", allowSet).ok).toBe(false);
  });
});
