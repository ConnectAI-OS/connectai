// Approval-gate constants (F7). Ported from Stafr's APPROVAL_TTL_MS + the
// advisory-lock key idiom.

/**
 * Time-to-live for a PENDING ProposedAction before the expiry sweep flips it to
 * a terminal state. 7 days matches Stafr's documented inbox design (owners may
 * be away for a long weekend). The cutoff is derived from
 * `createdAt + APPROVAL_TTL_MS` (no `expiresAt` column adopted for MVP; see the
 * F7 spec Adaptation note).
 */
export const APPROVAL_TTL_MS = 7 * 24 * 60 * 60_000;

/**
 * Advisory-lock key for the expiry sweep. Two API replicas running the sweep
 * concurrently take `pg_try_advisory_xact_lock(hashtext(<this key>))`; only one
 * acquires it, the other no-ops (two-replica safety, ported from Stafr's
 * cron-sweep-expired-reviews).
 */
export const SWEEP_EXPIRED_LOCK_KEY = "cobrain-sweep-expired-proposals";

/** Max proposals swept per pass so a flood on one workspace cannot starve a tick. */
export const SWEEP_BATCH_SIZE = 100;

/** Reserved gate / decision error codes (mirror the tool-bus reserved codes). */
export const RUNTIME_ERROR_AWAITING_APPROVAL = "AWAITING_APPROVAL";
export const RUNTIME_ERROR_APPROVAL_REJECTED = "APPROVAL_REJECTED";
export const RUNTIME_ERROR_CROSS_WORKSPACE_DENIED = "CROSS_WORKSPACE_DENIED";
export const RUNTIME_ERROR_PROPOSAL_NOT_FOUND = "PROPOSAL_NOT_FOUND";
export const RUNTIME_ERROR_ACT_FAILED = "ACT_FAILED";
/** EDIT decision arrived without a non-empty editedPayload (fs-1). */
export const RUNTIME_ERROR_EDIT_PAYLOAD_REQUIRED = "EDIT_PAYLOAD_REQUIRED";
/**
 * EDIT was requested for an action with NO declared editable surface (no
 * `editableDraft` descriptor). We FAIL CLOSED: an action whose editable
 * allowlist is unknown must not store a verbatim client payload (which could
 * carry a foreign recipient/attendee). Approve or reject it instead. (review-82)
 */
export const RUNTIME_ERROR_EDIT_NOT_SUPPORTED = "EDIT_NOT_SUPPORTED";
/**
 * The resolved tool has no persistence.input redactor, so the ledger cannot be
 * written fail-closed (cc-0). We refuse rather than hash/store a raw payload.
 */
export const RUNTIME_ERROR_REDACTION_UNAVAILABLE = "REDACTION_UNAVAILABLE";
