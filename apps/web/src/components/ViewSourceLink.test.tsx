// ViewSourceLink (BINDING, database.md section 6): the breadcrumb affordance
// renders a "view source" link when a permalink exists, and DEGRADES HONESTLY to
// "derived; source no longer available" (a dead breadcrumb) when it does not.
// This coverage moved here from the retired AnswerView.test.tsx (#97).
// No em dashes (CLAUDE.md).
import { describe, it, expect } from "vitest";
import { screen } from "@testing-library/react";

import ViewSourceLink from "@/components/ViewSourceLink";
import { renderWithProviders } from "@/test/render";

describe("ViewSourceLink", () => {
  it("renders a live view-source link when the breadcrumb has a permalink", () => {
    renderWithProviders(
      <ViewSourceLink
        breadcrumb={{ provider: "GMAIL", externalId: "t1", permalink: "https://mail.example/t1" }}
        testId="cite-0"
      />,
    );
    const link = screen.getByTestId("cite-0");
    expect(link).toHaveTextContent(/view source/i);
    expect(link).toHaveAttribute("href", "https://mail.example/t1");
  });

  it("degrades honestly to 'derived; source no longer available' when there is no permalink", () => {
    renderWithProviders(
      <ViewSourceLink breadcrumb={{ provider: "GMAIL", externalId: "t1", permalink: null }} testId="cite-0" />,
    );
    expect(screen.queryByTestId("cite-0")).toBeNull();
    const dead = screen.getByTestId("cite-0-dead");
    expect(dead).toHaveTextContent(/derived; source no longer available/i);
  });

  it("takes the first breadcrumb with a permalink from an array (e.g. a Summary)", () => {
    renderWithProviders(
      <ViewSourceLink
        breadcrumb={[
          { provider: "GMAIL", externalId: "a", permalink: null },
          { provider: "GMAIL", externalId: "b", permalink: "https://mail.example/b" },
        ]}
        testId="cite-1"
      />,
    );
    expect(screen.getByTestId("cite-1")).toHaveAttribute("href", "https://mail.example/b");
  });

  it("degrades when the permalink is not an http(s) URL", () => {
    renderWithProviders(
      <ViewSourceLink breadcrumb={{ provider: "GMAIL", externalId: "t1", permalink: "javascript:alert(1)" }} testId="cite-2" />,
    );
    expect(screen.queryByTestId("cite-2")).toBeNull();
    expect(screen.getByTestId("cite-2-dead")).toBeInTheDocument();
  });
});
