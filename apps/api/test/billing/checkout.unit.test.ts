// Unit: createCheckoutSession builds the right Stripe Checkout params. Hermetic:
// the Stripe client is mocked (captures the create() args), prisma is a fake; no
// network, no DB. Proves the LOCKED trial shape (14-day card-up-front) and the
// new-customer vs existing-customer branches and the already-subscribed guard.

import { describe, expect, it, vi, beforeEach } from "vitest";
import type { PrismaClient } from "@connectai/database";

const create = vi.fn(async () => ({ url: "https://checkout.stripe.test/sess" }));

vi.mock("../../src/lib/billing/stripe-client.js", () => ({
  getStripeClient: () => ({ checkout: { sessions: { create } } }),
}));

process.env["STRIPE_PRICE_ID"] = "price_test_200";
process.env["WEB_ORIGIN"] = "http://localhost:5173";

// Imported AFTER the mock + env are set.
const { createCheckoutSession } = await import("../../src/lib/billing/checkout.js");
const { BillingError } = await import("../../src/lib/billing/errors.js");

function prisma(opts: {
  sub?: { stripeCustomerId: string | null; status: string } | null;
  ownerEmail?: string | null;
}): PrismaClient {
  return {
    subscription: { findUnique: async () => opts.sub ?? null },
    user: {
      findFirst: async () =>
        opts.ownerEmail === undefined || opts.ownerEmail === null
          ? null
          : { email: opts.ownerEmail },
    },
  } as unknown as PrismaClient;
}

beforeEach(() => create.mockClear());

describe("createCheckoutSession", () => {
  it("builds a subscription checkout with a 14-day card-up-front trial", async () => {
    const { url } = await createCheckoutSession(
      prisma({ sub: null, ownerEmail: "owner@acme.test" }),
      "wsp-1",
    );
    expect(url).toBe("https://checkout.stripe.test/sess");

    const args = create.mock.calls[0][0] as Record<string, unknown>;
    expect(args["mode"]).toBe("subscription");
    expect(args["line_items"]).toEqual([{ price: "price_test_200", quantity: 1 }]);
    expect(args["payment_method_collection"]).toBe("always");
    expect(args["allow_promotion_codes"]).toBe(true);
    expect(args["client_reference_id"]).toBe("wsp-1");
    expect(args["subscription_data"]).toMatchObject({
      trial_period_days: 14,
      metadata: { workspaceId: "wsp-1" },
    });
    expect(args["metadata"]).toEqual({ workspaceId: "wsp-1" });
    // New customer: email passed, no customer id.
    expect(args["customer_email"]).toBe("owner@acme.test");
    expect(args["customer"]).toBeUndefined();
    expect(String(args["success_url"])).toContain("/billing?status=success");
    expect(String(args["cancel_url"])).toContain("/billing?status=cancel");
  });

  it("reuses an existing Stripe customer id instead of an email", async () => {
    await createCheckoutSession(
      prisma({ sub: { stripeCustomerId: "cus_existing", status: "canceled" } }),
      "wsp-1",
    );
    const args = create.mock.calls[0][0] as Record<string, unknown>;
    expect(args["customer"]).toBe("cus_existing");
    expect(args["customer_email"]).toBeUndefined();
  });

  it("refuses when an active subscription already exists", async () => {
    await expect(
      createCheckoutSession(
        prisma({ sub: { stripeCustomerId: "cus_x", status: "active" } }),
        "wsp-1",
      ),
    ).rejects.toBeInstanceOf(BillingError);
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses when a trialing subscription already exists", async () => {
    await expect(
      createCheckoutSession(
        prisma({ sub: { stripeCustomerId: null, status: "trialing" } }),
        "wsp-1",
      ),
    ).rejects.toBeInstanceOf(BillingError);
    expect(create).not.toHaveBeenCalled();
  });
});
