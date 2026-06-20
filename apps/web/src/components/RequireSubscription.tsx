/**
 * RequireSubscription: the entitlement guard for the cloud SaaS app surface.
 *
 * It sits INSIDE RequireAuth (the user is already authenticated) and wraps the
 * core authed routes (/brain, /connections, /connect). It is the WEB-side pair of
 * the API entitlement hard gate (apps/api/src/middleware/entitlement.ts): the API
 * 403s an unentitled workspace's core routes, and this guard routes that same user
 * to /billing rather than into the app to hit those 403s.
 *
 * Cloud vs self-host: gating applies to the cloud (Firebase) mode ONLY. In local
 * (self-host) auth mode the substrate is governed by the self-host LICENSE, not by
 * a per-workspace Stripe subscription, so this guard never gates: it renders the
 * app immediately. The mode is read from RuntimeConfig.authMode (GET /config), the
 * same runtime signal the rest of the SPA uses.
 *
 * Kill-switch + fail-open: GET /billing/status returns entitled:true whenever the
 * server-side billing kill-switch (BILLING_ENABLED) is off, so with billing
 * disabled this guard opens for everyone (matching the API hook, which is a no-op
 * in that state). On a transient status-fetch error the guard FAILS OPEN (renders
 * the app): the API hard gate is the real enforcement point, so a billing-status
 * hiccup must not lock a paying user out of their workspace.
 *
 * No em dashes (CLAUDE.md).
 */

import { Navigate, Outlet } from "react-router-dom";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";

import { useAuthMode } from "@/context/RuntimeConfigContext";
import { useAsync } from "@/hooks/useAsync";
import { getBillingStatus } from "@/services/generated/api-client";

export default function RequireSubscription() {
  const authMode = useAuthMode();
  // Self-host (local) is governed by the license, not a Stripe subscription: never
  // gate. The hook is still declared above this branch's return to keep hook order
  // stable, but the fetch is skipped when not in cloud mode.
  const isCloud = authMode === "firebase";

  const { data, loading, error } = useAsync(
    (signal) => (isCloud ? getBillingStatus({ signal }) : Promise.resolve(null)),
    [isCloud],
  );

  if (!isCloud) {
    return <Outlet />;
  }

  if (loading) {
    return (
      <Box
        sx={{
          minHeight: "60vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <CircularProgress aria-label="Checking subscription" />
      </Box>
    );
  }

  // Fail open on a status-fetch error: the API hard gate is the real enforcement,
  // so a transient /billing/status failure must not strand a paying user.
  if (error) {
    return <Outlet />;
  }

  if (data && !data.entitled) {
    return <Navigate to="/billing" replace />;
  }

  return <Outlet />;
}
