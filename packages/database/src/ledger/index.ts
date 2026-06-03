// @connectai/database ledger barrel (F7). Re-exports the hashed
// ActionLedgerEntry chain helpers: the integrity-hash formula, the
// append-under-advisory-lock writer + the tool-bus LedgerPort adapter, and the
// chain verifier.

export {
  canonicalize,
  sha256,
  computeIntegrityHash,
  type LedgerHashMaterial,
} from "./integrity.js";
export {
  appendLedgerEntry,
  type AppendLedgerInput,
} from "./append.js";
export {
  createDatabaseLedgerPort,
  type DatabaseLedgerPort,
  type DatabaseLedgerAppendEntry,
} from "./port.js";
export {
  verifyWorkspaceChain,
  type ChainVerifyOutcome,
  type ChainVerifyResult,
} from "./verify.js";
