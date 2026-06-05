// B3: derive a knowledge-bank category (VOICE / POLICY / PLAYBOOK) from a
// ProceduralRecord's procedureKey.
//
// The derivation itself lives in @connectai/database so the demo seed (which
// cannot import from apps/*) shares the SAME rule, one source of truth. This
// module re-exports it so existing API import paths stay stable. The category is
// stamped on the row at creation and the read path falls back to this derivation
// for pre-B3 rows so no backfill is needed.
//
// No em dashes (CLAUDE.md).

export { categoryFromKey } from "@connectai/database";
