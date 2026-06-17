import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

import {
  RuntimeConfigProvider,
  RuntimeConfigValueProvider,
  useRuntimeConfig,
} from "@/context/RuntimeConfigContext";

const getConfig = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  getConfig: (...a: unknown[]) => getConfig(...a),
}));

function ReadInferenceMode() {
  const config = useRuntimeConfig();
  return <div data-testid="inference-mode">{config.inferenceMode}</div>;
}

describe("RuntimeConfigContext", () => {
  beforeEach(() => {
    getConfig.mockReset();
  });

  it("falls back to local auth but keeps inferenceMode unknown when /config fails", async () => {
    getConfig.mockRejectedValueOnce(new Error("network down"));
    render(
      <RuntimeConfigProvider loading={<div>loading</div>}>
        {() => <ReadInferenceMode />}
      </RuntimeConfigProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("inference-mode")).toHaveTextContent("unknown"),
    );
  });

  it("publishes a direct-value config including unknown inference mode", () => {
    render(
      <RuntimeConfigValueProvider
        config={{ authMode: "local", publicBaseUrl: "", inferenceMode: "unknown" }}
      >
        <ReadInferenceMode />
      </RuntimeConfigValueProvider>,
    );
    expect(screen.getByTestId("inference-mode")).toHaveTextContent("unknown");
  });
});
