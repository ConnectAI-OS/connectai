/**
 * AppShell: the authed application chrome.
 *
 *   - Top bar: the product mark, a connection-health pill (M5a STUB: READY when
 *     any connection is READY, else "Not connected"; M5b fills this with live
 *     per-source freshness), and the signed-in user + a sign-out control.
 *   - Side nav: the four surfaces (Feed, Ask, Brain, Connections). Feed/Ask/Brain
 *     are M5b placeholders behind this guard; Connections is the live M5a surface.
 *   - Renders the routed child via <Outlet/>.
 *
 * Built entirely from the @/theme tokens (the editorial ivory/ink/forest
 * palette) and MUI primitives. ONE palette: no second color system.
 *
 * No em dashes (CLAUDE.md).
 */

import { useState, type FormEvent } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import AppBar from "@mui/material/AppBar";
import Toolbar from "@mui/material/Toolbar";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";

import { useAuth } from "@/context/AuthContext";
import { useThemeMode } from "@/context/ThemeModeContext";
import { BrainWorkbenchOverlay } from "@/features/brain-workbench";
import { useFreshness } from "@/hooks/useFreshness";
import { palette } from "@/theme";

function MoonIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

function SunIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  );
}

function ThemeToggle() {
  const { mode, toggleMode } = useThemeMode();
  const nextLabel = mode === "dark" ? "Switch to light mode" : "Switch to dark mode";
  return (
    <Tooltip title={nextLabel}>
      <IconButton
        onClick={toggleMode}
        aria-label={nextLabel}
        data-testid="theme-toggle"
        size="small"
        sx={{ color: palette.text.secondary }}
      >
        {mode === "dark" ? <SunIcon /> : <MoonIcon />}
      </IconButton>
    </Tooltip>
  );
}

const NAV = [
  { to: "/dashboard", label: "Feed", end: true },
  { to: "/ask", label: "Ask", end: false },
  { to: "/brain", label: "Brain", end: false },
  { to: "/connections", label: "Connections", end: false },
] as const;

const SIDEBAR_WIDTH = 220;

/**
 * The connection-health pill (M5b: live status via useFreshness). Reflects the
 * worst-of across sources so the shell honestly surfaces attention:
 *   - any stale source -> status.alert "Needs attention" (REQ-S2/C-4: a stale
 *     source is flagged, never presented as current);
 *   - else any READY source -> status.active "Connected";
 *   - else neutral "Not connected".
 * The useFreshness hook is shared with the feed banner + the answer view so the
 * freshness verdict is consistent across surfaces (REQ-S4).
 */
function HealthPill() {
  const { anyStale, anyReady } = useFreshness();

  const label = anyStale
    ? "Needs attention"
    : anyReady
      ? "Connected"
      : "Not connected";
  const color = anyStale
    ? palette.status.alert
    : anyReady
      ? palette.status.active
      : palette.text.tertiary;

  return (
    <Chip
      size="small"
      label={label}
      data-testid="shell-health-pill"
      aria-label={`Connection status: ${label}`}
      sx={{
        bgcolor: anyReady && !anyStale ? palette.accent.faint : palette.bg.elevated,
        color,
        fontWeight: 600,
        borderRadius: 1,
        // A small status dot via a leading icon-like adornment.
        "&::before": {
          content: '""',
          display: "inline-block",
          width: 8,
          height: 8,
          borderRadius: "50%",
          backgroundColor: color,
          marginRight: 1,
        },
      }}
    />
  );
}

export default function AppShell() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const [brainWorkbenchPrompt, setBrainWorkbenchPrompt] = useState("");
  const [isBrainWorkbenchOpen, setIsBrainWorkbenchOpen] = useState(false);
  const [askQuery, setAskQuery] = useState("");

  const handleSignOut = async () => {
    await signOut();
    navigate("/login", { replace: true });
  };

  const openBrainWorkbench = (prompt: string) => {
    const trimmed = prompt.trim();
    if (!trimmed) return;

    setBrainWorkbenchPrompt(trimmed);
    setIsBrainWorkbenchOpen(true);
    setAskQuery("");
  };

  const handleAskSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    openBrainWorkbench(askQuery);
  };

  return (
    <Box sx={{ minHeight: "100vh", bgcolor: "background.default" }}>
      <AppBar
        position="fixed"
        elevation={0}
        sx={{
          bgcolor: palette.bg.surface,
          color: palette.text.primary,
          borderBottom: `1px solid ${palette.border.default}`,
        }}
      >
        <Toolbar sx={{ gap: 2 }}>
          <Typography
            variant="h6"
            sx={{ fontWeight: 700, letterSpacing: "-0.01em", flexShrink: 0 }}
          >
            ConnectAI
          </Typography>
          <Box sx={{ flexGrow: 1 }} />
          <Box
            component="form"
            onSubmit={handleAskSubmit}
            role="search"
            aria-label="Ask CoBrain"
            sx={{
              display: { xs: "none", md: "flex" },
              alignItems: "center",
              gap: 1,
              width: "min(38vw, 420px)",
            }}
          >
            <TextField
              size="small"
              placeholder="Ask what changed or what the Brain knows"
              value={askQuery}
              onChange={(event) => setAskQuery(event.target.value)}
              inputProps={{ "aria-label": "Ask CoBrain" }}
              sx={{
                flex: 1,
                minWidth: 0,
                "& .MuiInputBase-root": {
                  bgcolor: palette.bg.elevated,
                  borderRadius: 1.5,
                },
              }}
            />
            <Button
              type="submit"
              variant="contained"
              size="small"
              disabled={!askQuery.trim()}
              sx={{ minHeight: 40, px: 2 }}
            >
              Ask
            </Button>
          </Box>
          <HealthPill />
          {user?.email ? (
            <Typography
              variant="body2"
              sx={{ color: palette.text.secondary }}
              data-testid="signed-in-user"
            >
              {user.email}
            </Typography>
          ) : null}
          <ThemeToggle />
          <Button
            variant="text"
            size="small"
            onClick={handleSignOut}
            sx={{ color: palette.text.secondary }}
          >
            Sign out
          </Button>
        </Toolbar>
      </AppBar>

      {/* Side nav */}
      <Box
        component="nav"
        aria-label="Primary"
        sx={{
          position: "fixed",
          top: 64,
          bottom: 0,
          left: 0,
          width: SIDEBAR_WIDTH,
          borderRight: `1px solid ${palette.border.default}`,
          bgcolor: palette.bg.surface,
          py: 2,
        }}
      >
        <Stack spacing={0.5} sx={{ px: 1.5 }}>
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              style={{ textDecoration: "none" }}
            >
              {({ isActive }) => (
                <Box
                  sx={{
                    px: 2,
                    py: 1,
                    borderRadius: 1.5,
                    fontWeight: isActive ? 600 : 500,
                    color: isActive ? palette.accent.main : palette.text.secondary,
                    bgcolor: isActive ? palette.accent.faint : "transparent",
                    "&:hover": {
                      bgcolor: isActive ? palette.accent.faint : palette.bg.elevated,
                    },
                  }}
                >
                  {item.label}
                </Box>
              )}
            </NavLink>
          ))}
        </Stack>
      </Box>

      {/* Routed content */}
      <Box
        component="main"
        sx={{
          pt: "64px",
          pl: `${SIDEBAR_WIDTH}px`,
          minHeight: "100vh",
        }}
      >
        <Box sx={{ p: 4, maxWidth: 920, mx: "auto" }}>
          <Outlet />
        </Box>
      </Box>
      <BrainWorkbenchOverlay
        initialPrompt={brainWorkbenchPrompt}
        isOpen={isBrainWorkbenchOpen}
        onClose={() => setIsBrainWorkbenchOpen(false)}
      />
    </Box>
  );
}
