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
 * Responsive (CON-117 / CON-104f): the 232px rail is fixed-width on tablet and
 * desktop, but below ~640px it would leave only a sliver for content (390px ->
 * ~158px), so page bodies cramped and overflowed. At mobile widths the rail
 * collapses into a hamburger-toggled temporary Drawer and the content area takes
 * the full viewport, matching apps/web's responsive shell. `minWidth: 0` on the
 * content column lets wide children (the Health table) scroll inside their own
 * box instead of forcing the whole shell to overflow.
 *
 * No em dashes (CLAUDE.md).
 */

import { useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Drawer from "@mui/material/Drawer";
import IconButton from "@mui/material/IconButton";
import Typography from "@mui/material/Typography";
import useMediaQuery from "@mui/material/useMediaQuery";

import { useAuth } from "@/context/AuthContext";

type NavItem = { label: string; to: string; external?: boolean };
type NavSection = { heading: string; items: NavItem[] };

// Collapse the rail below this width. Tablet (768) and desktop (1440) keep the
// persistent rail; <= ~640px gets the Drawer (CON-117 evidence: clean at 768,
// broken at 390).
const MOBILE_QUERY = "(max-width:640px)";
const RAIL_WIDTH = 232;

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
  {
    heading: "Help",
    items: [
      // Docs lives in the web app, not the console. In local dev the web app is
      // on a different port; in production they share an origin. Using external:true
      // renders an <a> so the browser navigates correctly in both cases.
      { label: "Docs", to: "/docs", external: true },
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

function Wordmark() {
  return (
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
  );
}

function MenuGlyph() {
  return (
    <Box
      component="svg"
      width={20}
      height={20}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <line x1="3" y1="6" x2="21" y2="6" />
      <line x1="3" y1="12" x2="21" y2="12" />
      <line x1="3" y1="18" x2="21" y2="18" />
    </Box>
  );
}

export default function AppShell() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const handleSignOut = async () => {
    setDrawerOpen(false);
    await signOut();
    navigate("/login", { replace: true });
  };

  // Shared nav body for both the persistent rail and the mobile Drawer. The
  // footer pins to the bottom via mt:auto, so the host needs to be a full-height
  // flex column.
  const navBody = (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", p: 2 }}>
      <Box sx={{ px: 1, mb: 3 }}>
        <Wordmark />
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
          {section.items.map((item) =>
            item.external ? (
              <Box
                key={item.to}
                component="a"
                href={item.to}
                target="_blank"
                rel="noreferrer"
                sx={navLinkSx}
                onClick={() => setDrawerOpen(false)}
              >
                {item.label}
              </Box>
            ) : (
              <Box
                key={item.to}
                component={NavLink}
                to={item.to}
                sx={navLinkSx}
                onClick={() => setDrawerOpen(false)}
              >
                {item.label}
              </Box>
            )
          )}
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
  );

  return (
    <Box sx={{ display: "flex", minHeight: "100vh", bgcolor: "background.default" }}>
      {isMobile ? (
        <Drawer
          variant="temporary"
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          ModalProps={{ keepMounted: true }}
          aria-label="Operator sections"
          sx={{
            "& .MuiDrawer-paper": {
              width: RAIL_WIDTH,
              boxSizing: "border-box",
              bgcolor: "background.paper",
            },
          }}
        >
          <Box component="nav" aria-label="Operator sections" sx={{ height: "100%" }}>
            {navBody}
          </Box>
        </Drawer>
      ) : (
        <Box
          component="nav"
          aria-label="Operator sections"
          sx={{
            width: RAIL_WIDTH,
            flex: "none",
            borderRight: "1px solid",
            borderColor: "divider",
            bgcolor: "background.paper",
          }}
        >
          {navBody}
        </Box>
      )}

      <Box
        component="div"
        sx={{
          flex: 1,
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
          minHeight: "100vh",
        }}
      >
        {isMobile ? (
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 1,
              px: 2,
              py: 1.25,
              borderBottom: "1px solid",
              borderColor: "divider",
              bgcolor: "background.paper",
              position: "sticky",
              top: 0,
              zIndex: 1,
            }}
          >
            <IconButton
              aria-label="Open navigation menu"
              onClick={() => setDrawerOpen(true)}
              edge="start"
              size="small"
              sx={{ color: "text.secondary" }}
            >
              <MenuGlyph />
            </IconButton>
            <Wordmark />
          </Box>
        ) : null}

        <Box
          component="main"
          sx={{ flex: 1, minWidth: 0, p: { xs: 2.5, sm: 4 }, overflow: "auto" }}
        >
          <Outlet />
        </Box>
      </Box>
    </Box>
  );
}
