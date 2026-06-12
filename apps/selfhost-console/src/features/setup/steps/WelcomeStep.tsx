/**
 * WelcomeStep: the first wizard step. A brief, honest "let's stand up your instance"
 * intro that names what the wizard will do (admin login, inference), no marketing fluff
 * (design-brief anti-goals). The single action is Continue.
 *
 * No em dashes (CLAUDE.md).
 */

import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";

import WizardNote from "@/features/setup/WizardNote";

export default function WelcomeStep() {
  return (
    <Box sx={{ display: "grid", gap: 2.5 }}>
      <Box>
        <Typography variant="h2" sx={{ mb: 0.5 }}>
          Let&apos;s stand up your instance
        </Typography>
        <Typography color="text.secondary">
          A short, guided setup. You will create your first administrator login and choose how
          inference runs. No config files to hand-edit, no external accounts required.
        </Typography>
      </Box>

      <WizardNote title="What this wizard does">
        <Box component="ol" sx={{ m: 0, pl: 2.5, display: "grid", gap: 0.5 }}>
          <li>Create the first administrator (local password login).</li>
          <li>Confirm inference and download any required local models.</li>
          <li>Hand you a healthy operator console.</li>
        </Box>
      </WizardNote>
    </Box>
  );
}
