/**
 * LicensePage tests (CON-53 verification). Drives the page with a mocked generated
 * client, covering every async surface (state completeness lens):
 *   - loading -> armed active: status banner (load-bearing) + entitlement detail + meters;
 *   - dormant (armed:false): honest notice, NO import form, NO meters;
 *   - transport failure: plain-language Retry, not a stack trace;
 *   - writes blocked (degraded): the reads-always-work reassurance is rendered;
 *   - grace: the grace-days-remaining detail is shown;
 *   - import success: posts the token and swaps in the returned state;
 *   - import failure: the per-reason ApiError message is surfaced (token not persisted);
 *   - empty import is guarded client-side;
 *   - file upload populates the token textarea.
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import LicensePage from "@/features/license/LicensePage";
import { ApiError } from "@/services/api";
import type { LicenseStatus } from "@/services/generated/api-types";

const getLicenseStatus = vi.fn();
const importLicense = vi.fn();
vi.mock("@/services/generated/api-client", () => ({
  getLicenseStatus: (...a: unknown[]) => getLicenseStatus(...a),
  importLicense: (...a: unknown[]) => importLicense(...a),
}));

function armed(over: Partial<LicenseStatus> = {}): LicenseStatus {
  return {
    armed: true,
    status: "active",
    writes: "allow",
    tier: "team",
    expiresAt: "2027-01-01T00:00:00.000Z",
    graceDaysRemaining: 0,
    banner: "Your license is active.",
    usage: { workspaces: 2, seats: 5, connectors: 7 },
    limits: { max_workspaces: 5, max_seats: 25, max_connectors: 20 },
    ...over,
  };
}

const DORMANT: LicenseStatus = {
  armed: false,
  status: null,
  writes: null,
  tier: null,
  expiresAt: null,
  graceDaysRemaining: 0,
  banner: null,
  usage: null,
  limits: null,
};

describe("LicensePage", () => {
  beforeEach(() => {
    getLicenseStatus.mockReset();
    importLicense.mockReset();
  });

  it("renders the load-bearing banner, entitlement detail, and meters when armed + active", async () => {
    getLicenseStatus.mockResolvedValue(armed());
    render(<LicensePage />);

    const banner = await screen.findByTestId("license-banner");
    expect(banner).toHaveTextContent("Your license is active.");
    expect(screen.getByTestId("license-badge-active")).toHaveTextContent("Active");

    expect(screen.getByTestId("license-detail-tier")).toHaveTextContent("team");
    // The three limit/usage meters render with their counts.
    expect(screen.getByTestId("license-meter-workspaces-count")).toHaveTextContent("2 / 5");
    expect(screen.getByTestId("license-meter-seats-count")).toHaveTextContent("5 / 25");
    expect(screen.getByTestId("license-meter-connectors-count")).toHaveTextContent("7 / 20");

    // The import affordance is present (paste + upload).
    expect(screen.getByTestId("license-import-form")).toBeInTheDocument();
    expect(screen.getByTestId("license-upload-button")).toBeInTheDocument();
  });

  it("renders expiry as a UTC calendar date (no west-of-UTC off-by-one)", async () => {
    // expiresAt is UTC midnight on 2027-01-01. Rendering must show Jan 1, not the prior
    // day, regardless of the host timezone (QA off-by-one nit, CON-53).
    getLicenseStatus.mockResolvedValue(armed({ expiresAt: "2027-01-01T00:00:00.000Z" }));
    render(<LicensePage />);

    const expires = await screen.findByTestId("license-detail-expires");
    expect(expires).toHaveTextContent("Jan 1, 2027");
  });

  it("renders the dormant notice with NO import form or meters when unarmed (cloud / OSS build)", async () => {
    getLicenseStatus.mockResolvedValue(DORMANT);
    render(<LicensePage />);

    expect(await screen.findByTestId("license-dormant")).toHaveTextContent(/not active/i);
    // The import affordance and meters are hidden: nothing to enforce or import.
    expect(screen.queryByTestId("license-import-form")).not.toBeInTheDocument();
    expect(screen.queryByTestId("license-meters")).not.toBeInTheDocument();
  });

  it("shows a plain-language Retry on a transport failure", async () => {
    getLicenseStatus.mockRejectedValueOnce(new Error("network down"));
    render(<LicensePage />);

    const retry = await screen.findByTestId("license-retry");
    expect(screen.getByRole("alert")).toHaveTextContent(/could not read the license state/i);

    // Retry refetches and renders the armed state.
    getLicenseStatus.mockResolvedValueOnce(armed());
    await userEvent.click(retry);
    expect(await screen.findByTestId("license-banner")).toBeInTheDocument();
  });

  it("surfaces the reads-always-work reassurance when writes are blocked (degraded)", async () => {
    getLicenseStatus.mockResolvedValue(
      armed({ status: "degraded", writes: "block", banner: "Your license has lapsed. New writes are paused." }),
    );
    render(<LicensePage />);

    expect(await screen.findByTestId("license-banner")).toHaveTextContent(/paused/i);
    expect(screen.getByTestId("license-badge-degraded")).toHaveTextContent("Degraded");
    expect(screen.getByTestId("license-reads-note")).toHaveTextContent(/reading and querying.*unaffected/i);
  });

  it("shows grace days remaining in the grace state", async () => {
    getLicenseStatus.mockResolvedValue(
      armed({ status: "grace", graceDaysRemaining: 12, banner: "Your license expired; you are in a 14 day grace period." }),
    );
    render(<LicensePage />);

    expect(await screen.findByTestId("license-badge-grace")).toHaveTextContent("Grace period");
    expect(screen.getByTestId("license-detail-grace")).toHaveTextContent("12 days");
  });

  it("imports a pasted token and swaps in the returned state", async () => {
    getLicenseStatus.mockResolvedValue(armed({ status: "unlicensed", writes: "block", tier: null, banner: "No license." }));
    importLicense.mockResolvedValue(armed({ status: "active", tier: "scale", banner: "Your license is active." }));
    render(<LicensePage />);

    await screen.findByTestId("license-import-form");
    await userEvent.type(screen.getByTestId("license-token-input"), "v4.public.signed-token");
    await userEvent.click(screen.getByTestId("license-import-submit"));

    await waitFor(() => expect(importLicense).toHaveBeenCalledWith({ token: "v4.public.signed-token" }, expect.anything()));
    expect(await screen.findByTestId("license-import-success")).toBeInTheDocument();
    // The new state is reflected.
    expect(screen.getByTestId("license-detail-tier")).toHaveTextContent("scale");
    expect(screen.getByTestId("license-badge-active")).toBeInTheDocument();
  });

  it("surfaces the per-reason verify failure and does not change state", async () => {
    getLicenseStatus.mockResolvedValue(armed());
    importLicense.mockRejectedValue(
      new ApiError("This license signature is invalid. The file may be corrupted or was not issued by ConnectAI.", 400, "LICENSE_INVALID"),
    );
    render(<LicensePage />);

    await screen.findByTestId("license-import-form");
    await userEvent.type(screen.getByTestId("license-token-input"), "garbage");
    await userEvent.click(screen.getByTestId("license-import-submit"));

    expect(await screen.findByTestId("license-import-error")).toHaveTextContent(/signature is invalid/i);
    // The prior active state is untouched.
    expect(screen.getByTestId("license-badge-active")).toBeInTheDocument();
  });

  it("guards an empty import client-side (no API call)", async () => {
    getLicenseStatus.mockResolvedValue(armed());
    render(<LicensePage />);

    await screen.findByTestId("license-import-form");
    await userEvent.click(screen.getByTestId("license-import-submit"));

    expect(importLicense).not.toHaveBeenCalled();
    expect(await screen.findByTestId("license-import-error")).toHaveTextContent(/paste a license token/i);
  });

  it("populates the token textarea from an uploaded file", async () => {
    getLicenseStatus.mockResolvedValue(armed());
    render(<LicensePage />);

    await screen.findByTestId("license-import-form");
    const file = new File(["v4.public.from-file"], "license.lic", { type: "text/plain" });
    await userEvent.upload(screen.getByTestId("license-file-input"), file);

    await waitFor(() =>
      expect(screen.getByTestId("license-token-input")).toHaveValue("v4.public.from-file"),
    );
  });
});
