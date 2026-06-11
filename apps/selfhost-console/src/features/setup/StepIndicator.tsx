/**
 * StepIndicator: the left step rail of the first-run wizard (Swiss-grid, variant-2
 * mockup). A numbered list of steps with a done / active / upcoming state, each carrying
 * a text label (never color alone, design-brief accessibility). The current step is
 * marked aria-current.
 *
 * No em dashes (CLAUDE.md).
 */

import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";

export type StepState = "done" | "active" | "upcoming";

export interface WizardStep {
  key: string;
  label: string;
}

export default function StepIndicator({
  steps,
  currentIndex,
}: {
  steps: WizardStep[];
  currentIndex: number;
}) {
  return (
    <Box component="ol" aria-label="Setup steps" sx={{ listStyle: "none", m: 0, p: 0, display: "grid", gap: 1.25 }}>
      {steps.map((step, i) => {
        const state: StepState = i < currentIndex ? "done" : i === currentIndex ? "active" : "upcoming";
        return (
          <Box
            key={step.key}
            component="li"
            aria-current={state === "active" ? "step" : undefined}
            sx={{ display: "flex", alignItems: "center", gap: 1.25 }}
          >
            <Box
              aria-hidden
              sx={{
                width: 24,
                height: 24,
                flex: "none",
                borderRadius: "50%",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontFamily: "var(--con-mono)",
                fontSize: 12,
                fontWeight: 600,
                border: "1px solid",
                borderColor: state === "upcoming" ? "divider" : "primary.main",
                bgcolor: state === "active" ? "primary.main" : state === "done" ? "action.selected" : "transparent",
                color:
                  state === "active"
                    ? "primary.contrastText"
                    : state === "done"
                      ? "primary.main"
                      : "text.disabled",
              }}
            >
              {state === "done" ? "✓" : i + 1}
            </Box>
            <Box sx={{ display: "grid" }}>
              <Typography
                sx={{
                  fontFamily: "var(--con-mono)",
                  fontSize: 9,
                  letterSpacing: "0.1em",
                  textTransform: "uppercase",
                  color: "text.disabled",
                  lineHeight: 1.2,
                }}
              >
                {`Step ${i + 1}`}
              </Typography>
              <Typography
                sx={{
                  fontSize: 13,
                  fontWeight: state === "active" ? 600 : 500,
                  color: state === "upcoming" ? "text.secondary" : "text.primary",
                  lineHeight: 1.3,
                }}
              >
                {step.label}
                <Box component="span" className="con-mono" sx={{ ml: 0.75, fontSize: 10, color: "text.disabled" }}>
                  {state === "done" ? "(done)" : state === "active" ? "(current)" : ""}
                </Box>
              </Typography>
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}
