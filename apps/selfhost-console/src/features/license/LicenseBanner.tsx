/**
 * LicenseBanner (CON-34 PR2; design §5.3 "the prominent GRACE/DEGRADED banner
 * surfaced app-wide"). Mounted once in the AppShell above the routed content, it
 * fetches the license state and renders a prominent, non-blocking banner whenever
 * the license is anything other than ACTIVE (grace / degraded / unlicensed /
 * frozen), with a link to the License page to renew. It renders nothing when
 * ACTIVE, when the layer is not armed (cloud mode), or while loading / on error
 * (the banner must never itself break the shell).
 *
 * The banner is load-bearing UI, not a footnote: a lapsed license still serves
 * reads, so the operator's only signal that NEW writes are paused is this banner.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useRef, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";

import { getLicenseState, type LicenseState } from "@/services/license";
import { statusSeverity, statusLabel, shouldBanner } from "@/features/license/license-display";

export default function LicenseBanner() {
  const [state, setState] = useState<LicenseState | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    getLicenseState(controller.signal)
      .then((data) => {
        if (mountedRef.current && !controller.signal.aborted) setState(data);
      })
      .catch(() => {
        // A failed fetch must never break the shell; the License page surfaces
        // load errors with a retry. Here we simply render no banner.
      });
    return () => {
      mountedRef.current = false;
      controller.abort();
    };
  }, []);

  // Render nothing unless the layer is armed AND the state warrants a banner.
  if (!state || !state.armed || !state.banner || !shouldBanner(state.status)) return null;

  return (
    <Alert
      severity={statusSeverity(state.status)}
      data-testid="app-license-banner"
      sx={{ mb: 3, borderRadius: 0 }}
      action={
        <Button color="inherit" size="small" component={RouterLink} to="/license">
          Manage license
        </Button>
      }
    >
      <strong>{statusLabel(state.status)}.</strong> {state.banner}
    </Alert>
  );
}
