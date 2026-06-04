// B3: derive a knowledge-bank category (VOICE / POLICY / PLAYBOOK) from a
// ProceduralRecord's procedureKey.
//
// Until B3, the Voice/Policies/Playbooks split was a FE convention over the
// procedureKey (seed keys like "voice.opening" / "playbook.investor_nudge", and
// the production synthesizer's "<connector>:policy:<hash>"). This makes the
// category first-class: it is stamped on the row at creation, and the read path
// falls back to this derivation for pre-B3 rows so no backfill is needed.
//
// The rule mirrors the prior FE split but is robust to both the dot-form seed
// keys and the colon-form synthesizer keys: if any segment names a category, use
// it; otherwise default to POLICY (the synthesizer only emits policies today).
//
// No em dashes (CLAUDE.md).

import type { ProcedureCategory } from "@connectai/database";

export function categoryFromKey(procedureKey: string): ProcedureCategory {
  const segments = procedureKey.toLowerCase().split(/[:.]/);
  if (segments.includes("voice")) return "VOICE";
  if (segments.includes("playbook")) return "PLAYBOOK";
  return "POLICY";
}
