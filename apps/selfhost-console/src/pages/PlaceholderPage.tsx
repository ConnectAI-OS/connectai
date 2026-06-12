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
import Typography from "@mui/material/Typography";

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
      <Typography
        component="span"
        sx={{
          fontFamily: "var(--con-mono)",
          fontSize: 11,
          letterSpacing: "0.1em",
          textTransform: "uppercase",
          color: "text.secondary",
        }}
      >
        {section}
      </Typography>
      <Typography id="page-title" variant="h1" sx={{ mt: 0.5, mb: 1.5 }}>
        {title}
      </Typography>
      <Typography variant="body1" color="text.secondary">
        {description}
      </Typography>
      <Box
        sx={{
          mt: 3,
          p: 2,
          border: "1px solid",
          borderColor: "divider",
          borderRadius: 1,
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
