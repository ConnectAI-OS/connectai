/**
 * AppShell: the operator shell, Swiss-grid "Quiet Instrument" ops register
 * (design-brief.md, variant-2 mockup). A persistent 232px left nav rail with the
 * Operate / Admin sections frames a routed content area (<Outlet/>).
 *
 * The shell renders inside the console ThemeProvider (createConnectAITheme), so it
 * shares the cloud product's design system. NO marketing, NO billing nav items
 * (REQ-U5, C-4).
 *
 * VISUAL PARITY (CON-104d / CON-108): the rail keeps its persistent (non-collapsing)
 * structure (the console nav has more sections than apps/web's three-item rail and
 * is an operator tool, design-brief variant-2), but its chrome now speaks the shared
 * language promoted in CON-104b: nav-item active/hover treatment (accent-wash pill +
 * accent ring), mono section eyebrows, the brand lockup, and the shared ease/duration
 * motion. The pages render serif titles + the refined button/input/card layer from the
 * shared MUI theme. apps/web equivalents: AppShell.tsx + app-kit.css (.sidebar/.nav-item).
 *
 * No em dashes (CLAUDE.md).
 */

import { NavLink, Outlet, useNavigate } from "react-router-dom";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";

import { useAuth } from "@/context/AuthContext";

type NavItem = { label: string; to: string };
type NavSection = { heading: string; items: NavItem[] };

// The operator nav. Operate is the primary work surface; Brain and Admin are the
// secondary sections from the variant-2 rail. Setup/Health/Connections/Ask are the
// make-or-break operator moments (design-brief moments 1-5); Settings is day-2
// config (TASK-21). Deliberately NO marketing / pricing / billing entries.
export const NAV_SECTIONS: NavSection[] = [
  {
    heading: "Operate",
    items: [
      { label: "Setup", to: "/setup" },
      { label: "Health", to: "/health" },
      { label: "Connections", to: "/connections" },
      { label: "Ask", to: "/ask" },
      { label: "Agents", to: "/agents" },
    ],
  },
  {
    heading: "Admin",
    items: [
      { label: "License", to: "/license" },
      { label: "Settings", to: "/settings" },
    ],
  },
];

// Nav items adopt apps/web's .nav-item chrome via the shared CSS-var tokens
// (the console sets data-theme=light pre-paint, so these resolve to the light
// palette): a quiet resting state, a panel-sunken hover, an accent-wash active
// pill with an accent ring, and the shared ease/duration motion plus a press scale.
const navLinkSx = {
  display: "block",
  padding: "9px 10px",
  borderRadius: "var(--radius-md)",
  fontSize: 13.5,
  fontWeight: 500,
  color: "text.secondary",
  textDecoration: "none",
  border: "1px solid transparent",
  letterSpacing: "-0.01em",
  transition:
    "background-color var(--dur-base) var(--ease-out), color var(--dur-base) var(--ease-out), border-color var(--dur-base) var(--ease-out), transform var(--dur-fast) var(--ease-out)",
  "&:hover": {
    backgroundColor: "var(--panel-sunken)",
    color: "text.primary",
  },
  "&:active": {
    transform: "scale(0.98)",
  },
  "&.active": {
    backgroundColor: "var(--accent-wash)",
    color: "var(--accent-ink)",
    borderColor: "var(--accent-ring, var(--line-strong))",
    fontWeight: 600,
  },
} as const;

export default function AppShell() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();

  const handleSignOut = async () => {
    await signOut();
    navigate("/login", { replace: true });
  };

  return (
    <Box sx={{ display: "flex", minHeight: "100vh", bgcolor: "background.default" }}>
      <Box
        component="nav"
        aria-label="Operator sections"
        sx={{
          width: 232,
          flex: "none",
          borderRight: "1px solid",
          borderColor: "divider",
          bgcolor: "var(--surface)",
          display: "flex",
          flexDirection: "column",
          p: "16px 12px",
        }}
      >
        <Box sx={{ px: 1, pt: "6px", pb: "14px" }}>
          <Typography
            sx={{
              fontSize: 18,
              fontWeight: 600,
              letterSpacing: "-0.02em",
              color: "var(--fg-strong)",
            }}
          >
            Connect<Box component="b" sx={{ color: "var(--accent)", fontWeight: 600 }}>AI</Box>{" "}
            <Box
              component="span"
              sx={{
                fontFamily: "var(--con-mono)",
                fontSize: 11,
                letterSpacing: "0.04em",
                color: "text.secondary",
              }}
            >
              Console
            </Box>
          </Typography>
        </Box>

        {NAV_SECTIONS.map((section) => (
          <Box key={section.heading} sx={{ mb: 2 }}>
            <Typography
              sx={{
                px: 1,
                mb: 0.75,
                fontFamily: "var(--con-mono)",
                fontSize: 10,
                fontWeight: 500,
                letterSpacing: "0.14em",
                textTransform: "uppercase",
                color: "var(--fg-subtle)",
              }}
            >
              {section.heading}
            </Typography>
            {section.items.map((item) => (
              <Box key={item.to} component={NavLink} to={item.to} sx={navLinkSx}>
                {item.label}
              </Box>
            ))}
          </Box>
        ))}

        <Box
          sx={{
            mt: "auto",
            pt: 2,
            borderTop: "1px solid",
            borderColor: "divider",
          }}
        >
          {user?.email ? (
            <Typography
              sx={{
                px: 1,
                mb: 1,
                fontSize: 11,
                fontFamily: "var(--con-mono)",
                color: "text.secondary",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {user.email}
            </Typography>
          ) : null}
          <Button
            onClick={() => void handleSignOut()}
            size="small"
            variant="outlined"
            fullWidth
          >
            Sign out
          </Button>
        </Box>
      </Box>

      <Box component="main" sx={{ flex: 1, p: 4, overflow: "auto" }}>
        <Outlet />
      </Box>
    </Box>
  );
}
