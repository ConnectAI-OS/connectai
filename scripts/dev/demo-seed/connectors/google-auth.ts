// Shared stub token repository for the Google connectors (gmail + calendar): only the token source is
// mocked (no vault); the transports are real and parse the synthetic fixtures. No em dashes.
import { ok, type AppResult } from "@connectai/result";

import { ACCOUNT_EMAIL } from "../fixtures/asterops.js";

/** A Google access-token repository stub. Gmail also reads the mailbox address. */
export function stubGoogleRepository() {
  return {
    getAccountAccessToken: async (): Promise<AppResult<string>> => ok("access-token-stub"),
    getAccountEmailAddress: async (): Promise<AppResult<string>> => ok(ACCOUNT_EMAIL),
  };
}
