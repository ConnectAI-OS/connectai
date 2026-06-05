// B3: categoryFromKey derives the knowledge-bank category from a procedureKey,
// robust to both the dot-form seed keys and the colon-form synthesizer keys.
import { describe, expect, it } from "vitest";

import { categoryFromKey } from "../../src/application/brain/procedure-category.js";

describe("categoryFromKey", () => {
  it("maps dot-form seed keys to their category", () => {
    expect(categoryFromKey("voice.opening")).toBe("VOICE");
    expect(categoryFromKey("playbook.investor_nudge")).toBe("PLAYBOOK");
    expect(categoryFromKey("policy.discount")).toBe("POLICY");
  });

  it("maps colon-form synthesizer keys by their category segment", () => {
    expect(categoryFromKey("gmail:policy:abc123")).toBe("POLICY");
    expect(categoryFromKey("gmail:voice:abc123")).toBe("VOICE");
    expect(categoryFromKey("slack:playbook:def456")).toBe("PLAYBOOK");
  });

  it("defaults unknown keys to POLICY (the synthesizer emits policies today)", () => {
    expect(categoryFromKey("gmail:abc123")).toBe("POLICY");
    expect(categoryFromKey("something_else")).toBe("POLICY");
  });

  it("is case-insensitive", () => {
    expect(categoryFromKey("VOICE.Opening")).toBe("VOICE");
  });
});
