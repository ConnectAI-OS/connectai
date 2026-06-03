/**
 * BillingPage: the paywall + subscription management surface.
 *
 * It is a sibling of the core routes (OUTSIDE RequireSubscription) so an
 * unentitled or brand-new workspace can always reach it. GET /billing/status
 * drives the view:
 *
 *   - not entitled -> a "Subscribe" call to action ($200/mo, 14-day free trial).
 *     The button calls POST /billing/checkout and redirects the browser to the
 *     Stripe-hosted Checkout URL.
 *   - active / trialing -> the current plan state (status + renewal/trial-end
 *     date) and a "Manage billing" button -> POST /billing/portal -> the Stripe
 *     customer portal (update card / cancel).
 *
 * The ?status=success|cancel query (set by the Checkout return URLs) renders a
 * one-time banner. After a successful checkout the subscription may take a beat
 * to sync from the webhook, so the success path reloads status.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import Alert from "@mui/material/Alert";
import CircularProgress from "@mui/material/CircularProgress";

import { useAsync } from "@/hooks/useAsync";
import {
  getBillingStatus,
  createCheckout,
  createPortal,
} from "@/services/generated/api-client";

const PRICE_LABEL = "$200/month";
const TRIAL_LABEL = "14-day free trial";

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleDateString(undefined, {
        year: "numeric",
        month: "long",
        day: "numeric",
      });
}

export default function BillingPage() {
  const [params, setParams] = useSearchParams();
  const checkoutOutcome = params.get("status"); // "success" | "cancel" | null
  const { data, loading, error, reload } = useAsync((signal) =>
    getBillingStatus({ signal }),
  );

  const [working, setWorking] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // A successful return from Checkout: clear the query and reload status. The
  // webhook that creates the Subscription row is asynchronous, so poll a few
  // times with backoff rather than reloading once (a single read can land before
  // the webhook and briefly show the paywall to someone who just paid).
  useEffect(() => {
    if (checkoutOutcome !== "success") return;
    // Drop the query param without capturing the live `params` (functional form).
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("status");
        return next;
      },
      { replace: true },
    );
    const timers = [0, 1000, 2500, 5000].map((ms) =>
      setTimeout(() => reload(), ms),
    );
    return () => timers.forEach(clearTimeout);
  }, [checkoutOutcome, reload, setParams]);

  const startCheckout = async (): Promise<void> => {
    setWorking(true);
    setActionError(null);
    try {
      const { url } = await createCheckout();
      window.location.assign(url);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Could not start checkout.");
      setWorking(false);
    }
  };

  const openPortal = async (): Promise<void> => {
    setWorking(true);
    setActionError(null);
    try {
      const { url } = await createPortal();
      window.location.assign(url);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Could not open the billing portal.");
      setWorking(false);
    }
  };

  const entitled = data?.entitled ?? false;
  const status = data?.status ?? null;
  const periodEnd = formatDate(data?.currentPeriodEnd ?? null);

  return (
    <Box sx={{ maxWidth: 560, mx: "auto", py: 6, px: 2 }}>
      <Typography variant="h4" gutterBottom>
        Billing
      </Typography>

      {checkoutOutcome === "cancel" && (
        <Alert severity="info" sx={{ mb: 2 }}>
          Checkout canceled. You can subscribe whenever you are ready.
        </Alert>
      )}
      {actionError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {actionError}
        </Alert>
      )}

      {loading ? (
        <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}>
          <CircularProgress aria-label="Loading billing status" />
        </Box>
      ) : error ? (
        <Alert severity="error" sx={{ mb: 2 }}>
          Could not load billing status. Please refresh.
        </Alert>
      ) : entitled ? (
        <Paper variant="outlined" sx={{ p: 3 }}>
          <Stack spacing={1.5}>
            <Typography variant="h6">ConnectAI subscription</Typography>
            <Typography color="text.secondary">
              Status: <strong>{status}</strong>
            </Typography>
            {periodEnd && (
              <Typography color="text.secondary">
                {status === "trialing" ? "Trial ends" : "Renews"} on {periodEnd}
                {data?.cancelAtPeriodEnd ? " (cancels at period end)" : ""}.
              </Typography>
            )}
            <Box sx={{ pt: 1 }}>
              <Button variant="outlined" disabled={working} onClick={openPortal}>
                {working ? "Opening..." : "Manage billing"}
              </Button>
            </Box>
          </Stack>
        </Paper>
      ) : (
        <Paper variant="outlined" sx={{ p: 3 }}>
          <Stack spacing={1.5}>
            <Typography variant="h6">Subscribe to ConnectAI</Typography>
            <Typography color="text.secondary">
              {PRICE_LABEL}, starting with a {TRIAL_LABEL}. Your card is collected
              up front and is not charged until the trial ends. Cancel anytime.
            </Typography>
            <Box sx={{ pt: 1 }}>
              <Button
                variant="contained"
                size="large"
                disabled={working}
                onClick={startCheckout}
              >
                {working ? "Redirecting..." : `Subscribe — ${PRICE_LABEL}`}
              </Button>
            </Box>
          </Stack>
        </Paper>
      )}
    </Box>
  );
}
