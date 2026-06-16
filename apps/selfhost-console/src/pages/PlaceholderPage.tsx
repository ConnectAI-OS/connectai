/**
 * PlaceholderPage: the S6 scaffold body for an operator section. S7 (wizard) and
 * S8 (operator surfaces) replace these with the real Setup / Health / Connections
 * / Ask / Settings screens. Kept intentionally minimal: a titled, monospace-tagged
 * panel in the Swiss-grid register so the shell + routing are provable now without
 * pre-building the surfaces those stages own.
 *
 * No em dashes (CLAUDE.md).
 */

import Box from "@mui/material/Box";

import PageHeader from "@/components/PageHeader";

export default function PlaceholderPage({
  title,
  section,
  description,
}: {
  title: string;
  section: string;
  description: string;
}) {
  return (
    <Box component="section" aria-labelledby="page-title" sx={{ maxWidth: 760 }}>
      <PageHeader section={section} title={title} titleId="page-title" description={description} />
      <Box
        sx={{
          mt: 2,
          p: 2,
          border: "1px solid",
          borderColor: "divider",
          borderRadius: "var(--radius-lg)",
          bgcolor: "var(--panel-sunken)",
          fontFamily: "var(--con-mono)",
          fontSize: 12,
          color: "text.secondary",
        }}
      >
        Placeholder. This surface is wired in a later stage.
      </Box>
    </Box>
  );
}
