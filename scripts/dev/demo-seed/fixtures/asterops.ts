// The AsterOps company entities, shared across every connector's fixtures so the same people, accounts,
// deals, and projects recur cross-connector (the whole point: cross-functional queries resolve). This
// is the COMPANY_BIBLE.md registry in code. All data synthetic; emails use *.example. The time anchor
// is relative ([NOW-42d, NOW+14d]) and resolved here once, so fixtures carry no hardcoded dates.
// No em dashes (CLAUDE.md).

const NOW = Date.now();
const DAY_MS = 24 * 60 * 60 * 1000;

/** ISO timestamp `n` days before now (n<0 = future). */
export function daysAgoIso(n: number): string {
  return new Date(NOW - n * DAY_MS).toISOString();
}
/** Epoch milliseconds `n` days before now, as a string (Gmail internalDate). */
export function daysAgoEpochMs(n: number): string {
  return String(NOW - n * DAY_MS);
}
/** Slack ts ("seconds.micros") `n` days before now. */
export function daysAgoSlackTs(n: number): string {
  return `${Math.floor((NOW - n * DAY_MS) / 1000)}.000100`;
}
/** Unix seconds (number) `n` days before now (Stripe `created`, Intercom `updated_at`). */
export function daysAgoUnixSec(n: number): number {
  return Math.floor((NOW - n * DAY_MS) / 1000);
}

/** The AsterOps mailbox (the connected account's own identity). Gmail threads must mention it. */
export const ACCOUNT_EMAIL = "joi@asterops.example";

export const PEOPLE = {
  ceo: { name: "Joi Reyes", email: "joi@asterops.example" },
  cto: { name: "Marcus Vogel", email: "marcus@asterops.example" },
  headSales: { name: "Priya Nair", email: "priya@asterops.example" },
  ae: { name: "Devon Clarke", email: "devon@asterops.example" },
  supportLead: { name: "Sofia Marin", email: "sofia@asterops.example" },
  pm: { name: "Alex Tan", email: "alex@asterops.example" },
  eng: { name: "Ravi Iyer", email: "ravi@asterops.example" },
  finance: { name: "Lena Brandt", email: "lena@asterops.example" },
} as const;

export const ACCOUNTS = {
  acme: { name: "Acme Robotics", contact: { name: "Tom Becker", email: "tom@acme.example" }, it: { name: "Ian Cole", email: "ian@acme.example" } },
  nimbus: { name: "Nimbus Logistics", contact: { name: "Dana Ortiz", email: "dana@nimbus.example" } },
  orion: { name: "Orion Health", contact: { name: "Grace Liu", email: "grace@orion.example" } },
  vela: { name: "Vela Foods", contact: { name: "Paul Mendez", email: "paul@vela.example" } },
} as const;
