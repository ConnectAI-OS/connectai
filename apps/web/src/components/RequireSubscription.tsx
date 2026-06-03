/**
 * RequireSubscription: the billing guard wrapping the CORE authed surface (feed,
 * ask, brain, connections). It sits INSIDE RequireAuth (so the user is already
 * authenticated and AppShell is mounted) and renders:
 *
 *   - loading      -> a centered spinner while GET /billing/status resolves.
 *   - entitled     -> <Outlet/> (the routed core page).
 *   - not entitled -> redirect to /billing (the paywall, which is a sibling route
 *     OUTSIDE this guard so it stays reachable).
 *
 * Entitlement is whatever the API says (status active|trialing): the same
 * predicate the API hard gate and the loop use, so the UI never disagrees with
 * enforcement. /billing/status is allowlisted by the API gate, so this fetch
 * succeeds even for an unentitled workspace.
 *
 * No em dashes (CLAUDE.md).
 */

import { Navigate, Outlet } from "react-router-dom";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";

import { useAsync } from "@/hooks/useAsync";
import { getBillingStatus } from "@/services/generated/api-client";

export default function RequireSubscription() {
  const { data, loading, error } = useAsync((signal) =>
    getBillingStatus({ signal }),
  );

  if (loading) {
    return (
      <Box
        sx={{
          minHeight: "40vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <CircularProgress aria-label="Checking subscription" />
      </Box>
    );
  }

  // On a status-fetch error, fail closed to the billing page rather than letting
  // the user into a surface the API will 403 anyway.
  if (error || !data?.entitled) {
    return <Navigate to="/billing" replace />;
  }

  return <Outlet />;
}
