// Typed billing error so the controller can map an expected guard failure (e.g.
// "already subscribed", "no customer yet") to a clean HTTP status + error code,
// while anything else surfaces as a generic 500.

import { ERROR_CODE, STATUS } from "../../constants.js";
import type { ErrorCode } from "../../constants.js";

export class BillingError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  constructor(message: string, code: ErrorCode, status: number) {
    super(message);
    this.name = "BillingError";
    this.code = code;
    this.status = status;
  }
}

/** The workspace already has an active/trialing subscription (checkout refused). */
export function alreadySubscribed(): BillingError {
  return new BillingError(
    "This workspace already has an active subscription.",
    ERROR_CODE.conflict,
    STATUS.conflict,
  );
}

/** The workspace has no Stripe customer yet (portal requested before checkout). */
export function noCustomer(): BillingError {
  return new BillingError(
    "No Stripe customer for this workspace. Complete a checkout first.",
    ERROR_CODE.conflict,
    STATUS.conflict,
  );
}
