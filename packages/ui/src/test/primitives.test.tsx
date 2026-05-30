import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Card, Pill } from "../primitives";

describe("UI primitives", () => {
  it("renders card and pill content", () => {
    render(
      <Card accent="forest">
        <h2>Trust surface</h2>
        <Pill tone="forest">Derived only</Pill>
      </Card>
    );

    expect(screen.getByText("Trust surface")).toBeTruthy();
    expect(screen.getByText("Derived only")).toBeTruthy();
  });
});

