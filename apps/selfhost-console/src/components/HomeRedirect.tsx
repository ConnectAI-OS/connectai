/**
 * HomeRedirect: the index ("/") landing decision.
 *
 * Reads GET /bootstrap/status (S2) to decide where an authenticated operator
 * lands: if the instance is not yet configured, send them to Setup (the S7 wizard,
 * still a placeholder in S6); once configured, send them to Health (the "it's
 * alive" surface). This is the S6 stub of the wizard-vs-console landing gate; S7
 * builds the real wizard. A failed status read is non-fatal: default to Health so
 * the operator is never stranded on the index by a transient hiccup.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";

import { bootstrapStatus } from "@/services/generated/api-client";

type Landing = "loading" | "/setup" | "/health";

export default function HomeRedirect() {
  const [landing, setLanding] = useState<Landing>("loading");

  useEffect(() => {
    let cancelled = false;
    bootstrapStatus()
      .then((status) => {
        if (cancelled) return;
        setLanding(status.configured ? "/health" : "/setup");
      })
      .catch(() => {
        // Non-fatal: bootstrap/status 404s outside local mode and may be briefly
        // unreachable. Default to Health so the operator lands somewhere usable.
        if (!cancelled) setLanding("/health");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (landing === "loading") {
    return (
      <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}>
        <CircularProgress aria-label="Loading" />
      </Box>
    );
  }

  return <Navigate to={landing} replace />;
}
