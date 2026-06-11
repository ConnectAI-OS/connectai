// Deployment-mode resolver tests. resolveDeploymentMode() reads
// COBRAIN_DEPLOYMENT_MODE and decides whether the self-host gateway guard is
// armed. Default is "cloud" (the gateway works as today); "selfhost" arms the
// fail-closed guard. An unknown value is a config error and THROWS (fail-closed:
// a typo must never silently default to cloud and re-open the billed gateway).

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resolveDeploymentMode,
  resolveInferenceMode,
  assertDeploymentInferenceCoherent,
} from "../deployment.js";
import {
  resolveDefaultModel,
  resolveDefaultEmbeddingModel,
} from "../models.js";

beforeEach(() => {
  delete process.env["COBRAIN_DEPLOYMENT_MODE"];
  delete process.env["COBRAIN_INFERENCE_PROVIDER"];
});

afterEach(() => {
  delete process.env["COBRAIN_DEPLOYMENT_MODE"];
  delete process.env["COBRAIN_INFERENCE_PROVIDER"];
});

describe("resolveDeploymentMode", () => {
  it("defaults to cloud when unset", () => {
    expect(resolveDeploymentMode()).toBe("cloud");
  });

  it("defaults to cloud when empty / whitespace", () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "   ";
    expect(resolveDeploymentMode()).toBe("cloud");
  });

  it("returns cloud for an explicit cloud value (case-insensitive)", () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "CLOUD";
    expect(resolveDeploymentMode()).toBe("cloud");
  });

  it("returns selfhost for an explicit selfhost value", () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhost";
    expect(resolveDeploymentMode()).toBe("selfhost");
  });

  it("accepts the self-host spelling", () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "self-host";
    expect(resolveDeploymentMode()).toBe("selfhost");
  });

  it("throws on an unknown value (fail-closed config error, never silent cloud)", () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhosted-typo";
    expect(() => resolveDeploymentMode()).toThrow(/COBRAIN_DEPLOYMENT_MODE/);
  });
});

describe("resolveInferenceMode (shared strict resolver, cor-2/cor-6)", () => {
  it("returns local for exactly 'ollama'", () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    expect(resolveInferenceMode()).toBe("local");
  });

  it("returns byo for exactly 'byo'", () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "byo";
    expect(resolveInferenceMode()).toBe("byo");
  });

  it("returns hosted when provider is unset", () => {
    expect(resolveInferenceMode()).toBe("hosted");
  });

  it("STRICT: non-canonical casing 'OLLAMA' is NOT local (matches dispatch fail-closed)", () => {
    // The dispatcher matches `provider === "ollama"` with no normalization, so
    // "OLLAMA" falls through to the gateway. The mode resolver must agree, else
    // the health probe would report ok:local while every real call fail-closes.
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "OLLAMA";
    expect(resolveInferenceMode()).toBe("hosted");
  });

  it("STRICT: ' ollama ' (whitespace) is NOT local", () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = " ollama ";
    expect(resolveInferenceMode()).toBe("hosted");
  });

  it("STRICT: 'BYO' is NOT byo", () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "BYO";
    expect(resolveInferenceMode()).toBe("hosted");
  });

  it("fails closed on a bad COBRAIN_DEPLOYMENT_MODE in the hosted branch", () => {
    // hosted resolution validates the deployment mode, so a typo surfaces loudly
    // rather than silently reporting a wrong-but-plausible mode.
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "bogus";
    expect(() => resolveInferenceMode()).toThrow(/COBRAIN_DEPLOYMENT_MODE/);
  });

  it("is provably unified with dispatch: resolveDefaultModel routes on the SAME mode", () => {
    // ollama -> local -> the OLLAMA_LOCAL catalog entry.
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    expect(resolveInferenceMode()).toBe("local");
    expect(resolveDefaultModel().provider).toBe("OLLAMA");
    expect(resolveDefaultEmbeddingModel().provider).toBe("OLLAMA");

    // byo -> byo -> the BYO catalog entry.
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "byo";
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhost";
    expect(resolveInferenceMode()).toBe("byo");
    expect(resolveDefaultModel().provider).toBe("BYO");
    expect(resolveDefaultEmbeddingModel().provider).toBe("BYO");

    // Non-canonical "OLLAMA" -> hosted -> the GATEWAY default (in cloud mode).
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "OLLAMA";
    delete process.env["COBRAIN_DEPLOYMENT_MODE"];
    expect(resolveInferenceMode()).toBe("hosted");
    expect(resolveDefaultModel().provider).toBe("GATEWAY");
  });
});

describe("assertDeploymentInferenceCoherent (S3 / sec-1 boot guard)", () => {
  it("ollama + selfhost: OK (armed, intended)", () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhost";
    expect(() => assertDeploymentInferenceCoherent()).not.toThrow();
  });

  it("byo + selfhost: OK (armed, intended)", () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "byo";
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "selfhost";
    expect(() => assertDeploymentInferenceCoherent()).not.toThrow();
  });

  it("ollama + deployment-mode UNSET: THROWS (self-host signal, guard not armed)", () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    // COBRAIN_DEPLOYMENT_MODE unset -> resolves cloud -> guard dormant.
    expect(() => assertDeploymentInferenceCoherent()).toThrow(/refusing to boot/i);
    expect(() => assertDeploymentInferenceCoherent()).toThrow(
      /COBRAIN_DEPLOYMENT_MODE=selfhost/,
    );
  });

  it("byo + deployment-mode UNSET: THROWS (self-host signal, guard not armed)", () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "byo";
    expect(() => assertDeploymentInferenceCoherent()).toThrow(/refusing to boot/i);
  });

  it("ollama + cloud (explicit): THROWS", () => {
    process.env["COBRAIN_INFERENCE_PROVIDER"] = "ollama";
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "cloud";
    expect(() => assertDeploymentInferenceCoherent()).toThrow(/refusing to boot/i);
  });

  it("gateway/cloud (provider unset): OK (no self-host signal, cloud/prod path)", () => {
    // Neither var set -> the multi-tenant SaaS default. No-op.
    expect(() => assertDeploymentInferenceCoherent()).not.toThrow();
  });

  it("cloud + gateway (provider unset, mode=cloud): OK", () => {
    process.env["COBRAIN_DEPLOYMENT_MODE"] = "cloud";
    expect(() => assertDeploymentInferenceCoherent()).not.toThrow();
  });
});
