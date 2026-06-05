// B3: derive a knowledge-bank category (VOICE / POLICY / PLAYBOOK) from a
// ProceduralRecord's procedureKey. Lives in @connectai/database so it is the ONE
// source of truth shared by the API (read-path fallback + write-path stamping)
// and the demo seed, which cannot import from apps/*.
//
// The rule is robust to both the dot-form seed keys ("voice.opening",
// "playbook.investor_nudge") and the colon-form synthesizer keys
// ("<connector>:policy:<hash>"): if any segment names a category, use it;
// otherwise default to POLICY (the synthesizer only emits policies today).
//
// No em dashes (CLAUDE.md).

import type { ProcedureCategory } from "./generated/prisma/index.js";

export function categoryFromKey(procedureKey: string): ProcedureCategory {
  const segments = procedureKey.toLowerCase().split(/[:.]/);
  if (segments.includes("voice")) return "VOICE";
  if (segments.includes("playbook")) return "PLAYBOOK";
  return "POLICY";
}
