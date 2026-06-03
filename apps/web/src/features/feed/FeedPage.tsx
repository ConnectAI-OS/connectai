/**
 * FeedPage (M5b): the take-action feed (the authed `/dashboard` landing).
 *
 * Fetches GET /insights?status=open + GET /proposals?status=PENDING and renders a
 * single ranked stream of cards: PENDING ProposalCards first (they need a
 * decision), then read-only InsightCards (ranked by confidence server-side).
 *
 * States:
 *   - loading skeleton,
 *   - empty state ("Nothing needs you right now"),
 *   - a STALE BANNER when any contributing connection is ACTION_REQUIRED (REQ-S2:
 *     a stale source is flagged + reconnectable, never presented as current). The
 *     banner links to Connections to reconnect.
 *
 * An ApiError surfaces as a Snackbar TOAST (distinct from a /query `declined`,
 * which is a first-class render in AnswerView, never a toast).
 *
 * No em dashes (CLAUDE.md).
 */

import { useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import Typography from "@mui/material/Typography";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Paper from "@mui/material/Paper";
import Skeleton from "@mui/material/Skeleton";
import Alert from "@mui/material/Alert";
import Snackbar from "@mui/material/Snackbar";
import Button from "@mui/material/Button";

import { useAsync } from "@/hooks/useAsync";
import { useFreshness, providerLabel } from "@/hooks/useFreshness";
import {
  listInsights,
  listProposals,
} from "@/services/generated/api-client";
import { palette } from "@/theme";
import InsightCard from "@/features/feed/InsightCard";
import ProposalCard from "@/features/feed/ProposalCard";

export default function FeedPage() {
  const insights = useAsync((signal) => listInsights({ status: "open" }, { signal }), []);
  const proposals = useAsync(
    (signal) => listProposals({ status: "PENDING" }, { signal }),
    [],
  );
  const freshness = useFreshness();

  const [toast, setToast] = useState<string | null>(null);

  const reloadFeed = () => {
    insights.reload();
    proposals.reload();
    freshness.reload();
  };

  const loading = insights.loading || proposals.loading;
  const insightRows = insights.data?.insights ?? [];
  const proposalRows = proposals.data?.proposals ?? [];
  const isEmpty = !loading && insightRows.length === 0 && proposalRows.length === 0;

  return (
    <Box>
      <Typography variant="h4" sx={{ fontWeight: 700, mb: 1 }}>
        Feed
      </Typography>
      <Typography variant="body1" sx={{ color: palette.text.secondary, mb: 3 }}>
        What needs you, by push. Drafted actions you can approve with one tap, and
        the insights behind them.
      </Typography>

      {freshness.anyStale ? (
        <Alert
          severity="warning"
          sx={{ mb: 3 }}
          data-testid="feed-stale-banner"
          action={
            <Button color="inherit" size="small" component={RouterLink} to="/connections">
              Reconnect
            </Button>
          }
        >
          {freshness.staleProviders.map(providerLabel).join(", ")} needs attention.
          This feed may not reflect the latest from that source.
        </Alert>
      ) : null}

      {loading ? (
        <Stack spacing={2} data-testid="feed-loading">
          {[0, 1].map((i) => (
            <Paper key={i} sx={{ p: 3 }}>
              <Skeleton variant="text" width="40%" />
              <Skeleton variant="text" width="90%" />
              <Skeleton variant="text" width="70%" />
            </Paper>
          ))}
        </Stack>
      ) : isEmpty ? (
        <Paper sx={{ p: 5, textAlign: "center" }} data-testid="feed-empty">
          <Typography variant="h6" sx={{ fontWeight: 600, mb: 1 }}>
            Nothing needs you right now
          </Typography>
          <Typography variant="body2" sx={{ color: palette.text.secondary }}>
            ConnectAI is watching your connected sources. When something needs your
            attention, it will show up here.
          </Typography>
        </Paper>
      ) : (
        <Stack spacing={2} data-testid="feed-stream">
          {proposalRows.map((p) => (
            <ProposalCard
              key={p.id}
              proposal={p}
              onDecided={reloadFeed}
              onError={setToast}
            />
          ))}
          {insightRows.map((ins) => (
            <InsightCard
              key={ins.id}
              insight={ins}
              onChanged={reloadFeed}
              onError={setToast}
            />
          ))}
        </Stack>
      )}

      <Snackbar
        open={toast !== null}
        autoHideDuration={6000}
        onClose={() => setToast(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      >
        <Alert severity="error" onClose={() => setToast(null)} data-testid="feed-error-toast">
          {toast}
        </Alert>
      </Snackbar>
    </Box>
  );
}
