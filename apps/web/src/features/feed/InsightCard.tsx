/**
 * InsightCard (M5b): a READ-ONLY proffered-insight card in the take-action feed.
 *
 * M4 invariant: an Insight is an OBSERVATION, not an action. This card has NO
 * approve/send affordance. It renders:
 *   - the derived `observation` + `rationale` (DERIVED template text, no raw
 *     body / subject / name),
 *   - a confidence affordance,
 *   - a "view source" breadcrumb link (best-effort; degrades to "derived; source
 *     no longer available"),
 *   - a dismiss control (a UI state -> POST /insights/:id/dismiss, REQ-U8),
 *   - and, ONLY on an actionable insight (an unanswered_email), a "Draft a reply"
 *     control -> POST /insights/:id/draft. That route creates a PENDING proposal
 *     paired to the insight (the resolved pending-proposal source). The founder
 *     then approves it on the resulting ProposalCard with one tap (founder at the
 *     edge: nothing sends without the explicit approval).
 *
 * UI/agent parity: draft-from-insight = the POST /insights/:id/draft route the
 * loop can also drive; dismiss = a UI-state flag, not a brain mutation.
 *
 * No em dashes (CLAUDE.md).
 */

import { useState } from "react";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";

import ViewSourceLink from "@/components/ViewSourceLink";
import { ApiError } from "@/services/api";
import {
  dismissInsight,
  draftFromInsight,
} from "@/services/generated/api-client";
import type { Insights } from "@/services/generated/api-types";
import { palette } from "@/theme";

type Insight = Insights["insights"][number];

function confidenceLabel(confidence: number): string {
  if (confidence >= 0.85) return "High confidence";
  if (confidence >= 0.6) return "Medium confidence";
  return "Low confidence";
}

export default function InsightCard({
  insight,
  onChanged,
  onError,
}: {
  insight: Insight;
  /** Re-fetch the feed after a dismiss or a draft creates a proposal. */
  onChanged: () => void;
  /** Surface an ApiError as a toast (an ApiError IS a toast, unlike a decline). */
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState<null | "dismiss" | "draft">(null);

  const handleDismiss = async () => {
    setBusy("dismiss");
    try {
      await dismissInsight({ id: insight.id });
      onChanged();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Could not dismiss the insight.");
    } finally {
      setBusy(null);
    }
  };

  const handleDraft = async () => {
    setBusy("draft");
    try {
      await draftFromInsight({ id: insight.id });
      onChanged();
    } catch (err) {
      onError(
        err instanceof ApiError
          ? err.message
          : "Could not draft a reply. Connect Gmail first, then try again.",
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <Paper sx={{ p: 3 }} data-testid={`insight-${insight.id}`}>
      <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1 }}>
        <Chip
          size="small"
          label="Insight"
          sx={{
            bgcolor: palette.accent.faint,
            color: palette.accent.main,
            fontWeight: 600,
            borderRadius: 1,
          }}
        />
        <Chip
          size="small"
          variant="outlined"
          label={confidenceLabel(insight.confidence)}
          sx={{ color: palette.text.secondary, borderRadius: 1 }}
        />
        <Box sx={{ flexGrow: 1 }} />
        <ViewSourceLink breadcrumb={insight.breadcrumb} testId={`insight-source-${insight.id}`} />
      </Stack>

      <Typography variant="h6" sx={{ fontWeight: 600, mb: 0.5 }}>
        {insight.observation}
      </Typography>
      <Typography variant="body2" sx={{ color: palette.text.secondary, mb: 2 }}>
        {insight.rationale}
      </Typography>

      <Stack direction="row" spacing={1}>
        {insight.actionable && !insight.hasPendingProposal ? (
          <Button
            variant="contained"
            size="small"
            onClick={handleDraft}
            disabled={busy !== null}
            data-testid={`insight-draft-${insight.id}`}
          >
            {busy === "draft" ? "Drafting..." : "Draft a reply"}
          </Button>
        ) : null}
        <Button
          variant="text"
          size="small"
          onClick={handleDismiss}
          disabled={busy !== null}
          sx={{ color: palette.text.tertiary }}
          data-testid={`insight-dismiss-${insight.id}`}
        >
          {busy === "dismiss" ? "Dismissing..." : "Dismiss"}
        </Button>
      </Stack>
    </Paper>
  );
}
