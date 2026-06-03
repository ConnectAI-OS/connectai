// Platform Stripe configuration, read from env. This is ONE ConnectAI-owned Stripe
// account (no Connect, no per-workspace keys), so these are process-global env
// vars, never DB columns and never the per-workspace Infisical vault (the vault's
// cred_<id> convention is for per-workspace provider secrets). See
// .claude/rules/database.md section 5 (no secrets in the DB).
//
// Each accessor fails loudly if its var is unset, so a misconfigured deploy
// surfaces at first use with a clear message rather than an opaque Stripe error.

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not configured`);
  return value;
}

/** The single recurring price the whole product bills on ($200/mo). */
export function getStripePriceId(): string {
  return required("STRIPE_PRICE_ID");
}

/** Secret used to verify inbound webhook signatures (whsec_...). */
export function getStripeWebhookSecret(): string {
  return required("STRIPE_WEBHOOK_SECRET");
}

/**
 * Public origin of the web app, used to build Checkout success/cancel URLs and
 * the billing-portal return URL. Mirrors the CORS origin default in index.ts.
 */
export function getAppUrl(): string {
  return process.env["WEB_ORIGIN"] ?? "http://localhost:5173";
}

// The 14-day card-up-front trial (locked product decision).
export const TRIAL_PERIOD_DAYS = 14;
