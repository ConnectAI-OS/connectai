/**
 * AppShell: the operator shell, Swiss-grid "Quiet Instrument" ops register
 * (design-brief.md, variant-2 mockup). A persistent left nav rail with the
 * Operate / Brain / Admin sections frames a routed content area (<Outlet/>). This
 * is the S6 scaffold: the nav + routing + sign-out are real; the section bodies
 * are placeholders (S7/S8 fill them).
 *
 * The shell renders inside the console ThemeProvider (createConnectAITheme), so it
 * shares the cloud product's design system. NO marketing, NO billing nav items
 * (REQ-U5, C-4).
 *
 * No em dashes (CLAUDE.md).
 */

import { NavLink, Outlet, useNavigate } from "react-router-dom";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";

import { useAuth } from "@/context/AuthContext";
import LicenseBanner from "@/features/license/LicenseBanner";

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
      { label: "Settings", to: "/settings" },
      { label: "License", to: "/license" },
    ],
  },
];

const navLinkSx = {
  display: "block",
  padding: "7px 10px",
  borderRadius: "6px",
  fontSize: 13,
  fontWeight: 500,
  color: "text.secondary",
  textDecoration: "none",
  "&.active": {
    backgroundColor: "action.selected",
    color: "primary.main",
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
          bgcolor: "background.paper",
          display: "flex",
          flexDirection: "column",
          p: 2,
        }}
      >
        <Box sx={{ px: 1, mb: 3 }}>
          <Typography
            sx={{
              fontFamily: "var(--con-mono)",
              fontSize: 12,
              letterSpacing: "0.08em",
              fontWeight: 600,
            }}
          >
            Connect<Box component="b" sx={{ color: "primary.main" }}>AI</Box>{" "}
            <Box component="span" sx={{ color: "text.secondary" }}>Console</Box>
          </Typography>
        </Box>

        {NAV_SECTIONS.map((section) => (
          <Box key={section.heading} sx={{ mb: 2.5 }}>
            <Typography
              sx={{
                px: 1,
                mb: 1,
                fontSize: 9,
                fontWeight: 600,
                letterSpacing: "0.1em",
                textTransform: "uppercase",
                color: "text.disabled",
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
        <LicenseBanner />
        <Outlet />
      </Box>
    </Box>
  );
}
