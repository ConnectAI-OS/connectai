import { describe, expect, it } from "vitest";
import { fixtureThemeVector } from "./fixture-brain.js";
import {
  embedZoomProofQuery,
  zoomProofThemeVector,
  vectorDistance,
} from "../fixtures/zoom-proof-brain.js";

describe("zoom proof fixture vectors", () => {
  it("maps Zoom-only and mixed-source proof questions to retrievable fixture themes", () => {
    const zoom = zoomProofThemeVector();
    const board = fixtureThemeVector("board_offsite");

    const zoomOnly = embedZoomProofQuery(
      "What did the Zoom meeting transcript decide about the pilot discount follow-up?",
    );
    expect(vectorDistance(zoomOnly, zoom)).toBeLessThanOrEqual(0.6);

    const mixed = embedZoomProofQuery(
      "What do connected sources say about the Q3 board offsite and the Zoom pilot discount follow-up?",
    );
    expect(vectorDistance(mixed, zoom)).toBeLessThanOrEqual(0.6);
    expect(vectorDistance(mixed, board)).toBeLessThanOrEqual(0.6);
  });
});
