/**
 * WizardNote: the info callout used across wizard steps (variant-2 mockup "wizard intro
 * note"). A quiet, bordered panel that states the truth the operator needs before acting
 * (e.g. where to find the setup token, that inference stays on their infra). Not an error
 * Alert: a neutral instrument-register note.
 *
 * No em dashes (CLAUDE.md).
 */

import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";

export default function WizardNote({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <Box
      sx={{
        p: 2,
        borderRadius: 1,
        border: "1px solid",
        borderColor: "divider",
        bgcolor: "action.hover",
        display: "grid",
        gap: 0.5,
      }}
    >
      {title ? (
        <Typography sx={{ fontSize: 13, fontWeight: 600 }}>{title}</Typography>
      ) : null}
      <Typography variant="body2" color="text.secondary" component="div">
        {children}
      </Typography>
    </Box>
  );
}
