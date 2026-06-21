/**
 * AppShell: the self-host console chrome, adopting the shared app-kit app-shell
 * (the hover-collapse rail built on packages/ui app-kit.css) for parity with
 * apps/web. A branded `.sidebar` (Operate / Admin / Help nav groups with line
 * icons + a user footer + the light/dark theme toggle) frames a `.main` column
 * (a topbar with the surface title + sign-out, over a scrolling <Outlet/>).
 *
 * NO marketing, NO billing nav items (REQ-U5, C-4). The pre-auth setup wizard is
 * a separate flow, so it is intentionally NOT a nav item here.
 *
 * No em dashes (CLAUDE.md).
 */

import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";

import connectaiMark from "@/assets/connectai-mark.svg";
import connectaiMarkPaper from "@/assets/connectai-mark-paper.svg";
import { Icon, type IconName } from "@/components/icons";
import { useAuth } from "@/context/AuthContext";
import { useThemeMode } from "@/context/ThemeModeContext";

type NavItem = { to: string; label: string; icon: IconName; external?: boolean };
type NavSection = { heading: string; items: NavItem[] };

// The operator nav. Operate is the primary work surface; Admin is day-2 config;
// Help links out to the web /docs surface. Deliberately NO marketing / pricing /
// billing / signup entries.
const NAV_SECTIONS: ReadonlyArray<NavSection> = [
  {
    heading: "Operate",
    items: [
      { label: "Health", to: "/health", icon: "activity" },
      { label: "Connections", to: "/connections", icon: "plug" },
      { label: "Ask", to: "/ask", icon: "search" },
      { label: "Agents", to: "/agents", icon: "spark" },
    ],
  },
  {
    heading: "Admin",
    items: [
      { label: "License", to: "/license", icon: "shield" },
      { label: "Settings", to: "/settings", icon: "settings" },
    ],
  },
  {
    heading: "Help",
    items: [
      // Docs lives in the web app, not the console. In local dev the web app is
      // on a different port; in production they share an origin. Rendering an <a>
      // (external) navigates correctly in both cases.
      { label: "Docs", to: "/docs", icon: "file", external: true },
    ],
  },
];

// Topbar title per surface.
const TITLES: Record<string, string> = {
  "/health": "Health",
  "/connections": "Connections",
  "/ask": "Ask",
  "/agents": "Agents",
  "/license": "License",
  "/settings": "Settings",
};

function initials(email: string | null | undefined): string {
  if (!email) return "CA";
  const handle = email.split("@")[0] ?? email;
  const parts = handle.split(/[._-]+/).filter(Boolean);
  const letters = parts.length >= 2 ? parts[0][0] + parts[1][0] : handle.slice(0, 2);
  return letters.toUpperCase();
}

export default function AppShell() {
  const { user, signOut } = useAuth();
  const { mode, toggleMode } = useThemeMode();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const title = TITLES[pathname] ?? "ConnectAI Console";
  const brandMark = mode === "dark" ? connectaiMarkPaper : connectaiMark;

  const handleSignOut = async () => {
    await signOut();
    navigate("/login", { replace: true });
  };

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="side-brand">
          <img src={brandMark} alt="" />
          <span className="wm">
            Connect<b>AI</b>
          </span>
        </div>

        {NAV_SECTIONS.map((section) => (
          <div key={section.heading}>
            <div className="side-section">{section.heading}</div>
            {section.items.map((item) =>
              item.external ? (
                <a
                  key={item.to}
                  className="nav-item"
                  href={item.to}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Icon name={item.icon} size={17} stroke={1.9} />
                  <span>{item.label}</span>
                </a>
              ) : (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) => "nav-item" + (isActive ? " active" : "")}
                >
                  <Icon name={item.icon} size={17} stroke={1.9} />
                  <span>{item.label}</span>
                </NavLink>
              ),
            )}
          </div>
        ))}

        <div className="side-spacer" />
        <div className="side-foot">
          <div className="avatar" aria-hidden="true">
            {initials(user?.email)}
          </div>
          <div className="who" data-testid="signed-in-user">
            {user?.email ?? "Operator"}
            <small>self-host</small>
          </div>
          <button
            className="theme-toggle"
            onClick={toggleMode}
            title={mode === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            aria-label={mode === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            data-testid="theme-toggle"
            type="button"
          >
            <Icon name={mode === "dark" ? "sun" : "moon"} size={15} />
          </button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div>
            <h1>{title}</h1>
          </div>
          <div className="right">
            <button className="btn btn-ghost" onClick={handleSignOut} type="button">
              Sign out
            </button>
          </div>
        </header>
        <div className="scroll">
          <div className="scroll-page">
            <Outlet />
          </div>
        </div>
      </div>
    </div>
  );
}
