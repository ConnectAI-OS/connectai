/**
 * RequireAuth: the route guard for the authed surface.
 *
 *   - status === 'loading'  -> a centered spinner (the SDK is resolving the
 *     persisted session).
 *   - unauthenticated       -> redirect to /login.
 *   - authenticated         -> render the <AppShell/> with the routed child via
 *     the shell's own <Outlet/>.
 *
 * No em dashes (CLAUDE.md).
 */

import { Navigate } from "react-router-dom";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";

import { useAuth } from "@/context/AuthContext";
import AppShell from "@/components/AppShell";

export default function RequireAuth() {
  const { status } = useAuth();

  if (status === "loading") {
    return (
      <Box
        sx={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          bgcolor: "background.default",
        }}
      >
        <CircularProgress aria-label="Loading session" />
      </Box>
    );
  }

  if (status === "unauthenticated") {
    return <Navigate to="/login" replace />;
  }

  return <AppShell />;
}
