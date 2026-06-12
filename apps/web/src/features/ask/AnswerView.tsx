/**
 * AnswerView (M5b): renders one routed /query answer.
 *
 * Design-brief principles C-2 (citations on every answer) + C-3 (freshness always
 * visible):
 *   - the grounded `answer` text,
 *   - a Citations list (each a "view source" breadcrumb link to the derived
 *     statement + the live original best-effort),
 *   - a FRESHNESS stamp ("as of last sync ...", from the per-source freshness),
 *   - a COVERAGE indicator (recent-window vs backfilling).
 *
 * The typed `declined` outcome is a FIRST-CLASS RENDER (texture), NOT an error
 * toast and NOT a blank (the design-brief's honest-degradation principle). The
 * decline reason selects the texture:
 *   - no-grounding: "nothing connected about that yet",
 *   - coverage-limit: "outside the window ConnectAI has covered so far",
 *   - stale: a contributing source is stale -> a reconnect prompt,
 *   - ambiguous: ask to narrow the question.
 * A thrown ApiError is handled by the caller (AskPage) as a toast; a `declined`
 * is NEVER a thrown error.
 *
 * A contributing STALE source is flagged inline (REQ-S2: never present stale as
 * current), whether the answer grounded or declined.
 *
 * PRIVACY: every rendered value is a derived statement or a breadcrumb link.
 *
 * No em dashes (CLAUDE.md).
 */

import { useId } from "react";
import { Link as RouterLink } from "react-router-dom";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Chip from "@mui/material/Chip";
import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";

import ViewSourceLink from "@/components/ViewSourceLink";
import AnswerCaveat from "@/components/AnswerCaveat";
import DrillDownChips from "@/components/DrillDownChips";
import ClarifyChips, { type ClarifyOption } from "@/components/ClarifyChips";
import { providerLabel } from "@/hooks/useFreshness";
import { declineText, declineAction, hasConnectedSources } from "@/lib/declineText";
import type { QueryAnswer } from "@/services/generated/api-types";
import { palette } from "@/theme";

function FreshnessStamp({ answer }: { answer: QueryAnswer }) {
  const { freshness, coverage } = answer;
  const staleSources = freshness.perSource.filter((s) => s.actionRequired);
  return (
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
      <Chip
        size="small"
        label={freshness.label}
        data-testid="freshness-stamp"
        sx={{
          bgcolor: palette.bg.elevated,
          color: palette.text.secondary,
          borderRadius: 1,
          fontWeight: 500,
        }}
      />
      <Chip
        size="small"
        variant="outlined"
        data-testid="coverage-indicator"
        label={
          coverage.backfilling
            ? "Coverage: still backfilling"
            : coverage.earliestCovered
              ? "Coverage: recent window"
              : "Coverage: building"
        }
        sx={{ color: palette.text.tertiary, borderRadius: 1 }}
      />
      {staleSources.length > 0 ? (
        <Chip
          size="small"
          data-testid="answer-stale-flag"
          label={`Stale: ${staleSources.map((s) => providerLabel(s.provider)).join(", ")}`}
          sx={{
            bgcolor: palette.bg.elevated,
            color: palette.status.alert,
            borderRadius: 1,
            fontWeight: 600,
          }}
        />
      ) : null}
    </Stack>
  );
}

export default function AnswerView({
  answer,
  onClarifyOption,
  onDeepen,
}: {
  answer: QueryAnswer;
  onClarifyOption?: (option: ClarifyOption) => void;
  // S4: re-query scoped to a provider ("search deeper in X"). Only the last turn wires it.
  onDeepen?: (provider: string) => void;
}) {
  // S3b: a stable id so a best-effort answer's text references the caveat banner via aria-describedby.
  const caveatId = useId();
  // S4: a clarify is NOT a grounded answer (declined:false but clarifying:true). Render the question +
  // option chips, never the freshness/citation chrome of a grounded answer.
  if (!answer.declined && answer.clarifying) {
    return (
      <Paper sx={{ p: 3 }} data-testid="answer-clarify-card">
        <ClarifyChips answer={answer} onOption={onClarifyOption} />
      </Paper>
    );
  }

  if (answer.declined) {
    const reason = answer.reason ?? "no-grounding";
    const action = declineAction(reason);
    return (
      <Paper sx={{ p: 3 }} data-testid="answer-declined">
        <Alert
          severity="info"
          icon={false}
          data-testid={`decline-${reason}`}
          action={
            action ? (
              <Button
                color="inherit"
                size="small"
                component={RouterLink}
                to={action.to}
                data-testid="decline-action"
              >
                {action.label}
              </Button>
            ) : undefined
          }
        >
          {declineText(reason, hasConnectedSources(answer))}
        </Alert>
        <Box sx={{ mt: 2 }}>
          <FreshnessStamp answer={answer} />
        </Box>
        {/* S4: a no-grounding decline with connected sources offers per-provider drill-down. */}
        {onDeepen && answer.drillDown ? <DrillDownChips drillDown={answer.drillDown} onDeepen={onDeepen} /> : null}
      </Paper>
    );
  }

  return (
    <Paper sx={{ p: 3 }} data-testid="answer-grounded">
      {/* S3b (D1): a best-effort-with-caveat answer shows the caveat banner BEFORE the answer text (so a
          screen reader announces it first), and the answer references it via aria-describedby. */}
      {answer.caveat ? <AnswerCaveat caveat={answer.caveat} id={caveatId} /> : null}
      <Typography
        variant="body1"
        sx={{ color: palette.text.primary, whiteSpace: "pre-wrap", mb: 2 }}
        {...(answer.caveat ? { "aria-describedby": caveatId } : {})}
      >
        {answer.answer}
      </Typography>

      <FreshnessStamp answer={answer} />

      {answer.citations.length > 0 ? (
        <>
          <Divider sx={{ my: 2 }} />
          <Typography
            variant="overline"
            sx={{ color: palette.text.tertiary, fontWeight: 700 }}
          >
            Citations
          </Typography>
          <Stack spacing={1} sx={{ mt: 1 }} data-testid="answer-citations">
            {answer.citations.map((c, i) => (
              <Box key={i} data-testid={`citation-${i}`}>
                <Typography variant="body2" sx={{ color: palette.text.secondary }}>
                  {c.statement}
                </Typography>
                <ViewSourceLink breadcrumb={c.breadcrumb} testId={`citation-source-${i}`} />
              </Box>
            ))}
          </Stack>
        </>
      ) : null}

      {/* S4: a best-effort (caveated) answer offers per-provider drill-down. */}
      {onDeepen && answer.drillDown ? <DrillDownChips drillDown={answer.drillDown} onDeepen={onDeepen} /> : null}
    </Paper>
  );
}
