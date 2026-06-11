/**
 * DoneStep: the final wizard step. A summary of what was configured (admin email, auth mode,
 * inference mode, models ready) and the "Enter console" action, which the orchestrator wires to
 * navigate to /health (the "it's alive" surface). Honest and brief, no celebration fluff.
 *
 * No em dashes (CLAUDE.md).
 */

import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";

function SummaryRow({ k, v }: { k: string; v: string }) {
  return (
    <Box sx={{ display: "flex", justifyContent: "space-between", gap: 2, py: 0.75 }}>
      <Typography sx={{ fontSize: 10, letterSpacing: "0.08em", textTransform: "uppercase", color: "text.disabled" }}>
        {k}
      </Typography>
      <Typography className="con-mono" sx={{ fontSize: 13, color: "text.primary" }}>
        {v}
      </Typography>
    </Box>
  );
}

export default function DoneStep({
  adminEmail,
  inferenceMode,
  modelsReady,
}: {
  adminEmail: string;
  inferenceMode: string;
  modelsReady: boolean;
}) {
  return (
    <Box sx={{ display: "grid", gap: 2.5 }}>
      <Box>
        <Typography variant="h2" sx={{ mb: 0.5 }}>
          You&apos;re set up
        </Typography>
        <Typography color="text.secondary">
          Your instance is configured. Enter the console to check health and connect your tools.
        </Typography>
      </Box>

      <Box
        sx={{
          border: "1px solid",
          borderColor: "divider",
          borderRadius: 1,
          px: 2,
          py: 1,
          divide: "y",
        }}
      >
        <SummaryRow k="Administrator" v={adminEmail || "created"} />
        <SummaryRow k="Auth" v="local password" />
        <SummaryRow k="Inference" v={inferenceMode} />
        <SummaryRow
          k="Models"
          v={inferenceMode === "local" ? (modelsReady ? "ready" : "downloading") : "not applicable"}
        />
      </Box>
    </Box>
  );
}
