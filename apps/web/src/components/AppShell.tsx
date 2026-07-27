/**
 * AppShell: the authed application chrome, rebuilt to the Claude Design handoff
 * (cobrain-design-system web-app kit). A bespoke `.app` grid: a branded sidebar
 * (workspace nav with line icons + a user footer + the light/dark toggle) and a
 * main column (a topbar with the surface title + a "sensing" pulse over a
 * scrolling outlet).
 *
 * The shell uses a collapsed rail that expands on hover/focus. Past chats live
 * in the Brain page rail instead of the shell.
 *
 * No em dashes (CLAUDE.md).
 */

import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";

import connectaiMark from "@/assets/connectai-mark.svg";
import connectaiMarkPaper from "@/assets/connectai-mark-paper.svg";
import { Icon, type IconName } from "@/components/icons";
import { useAuth } from "@/context/AuthContext";
import { useThemeMode } from "@/context/ThemeModeContext";
import { useFreshness } from "@/hooks/useFreshness";

type NavItem = { to: string; label: string; icon: IconName; end?: boolean };

const NAV: ReadonlyArray<NavItem> = [
  { to: "/brain", label: "Query", icon: "brain" },
  { to: "/graph", label: "Graph", icon: "graph" },
  { to: "/connections", label: "Connections", icon: "plug" },
  { to: "/connect", label: "Connect agent", icon: "spark" },
];

// Topbar title + mono subtitle per surface (handoff copy).
const TITLES: Record<string, { h: string; s: string }> = {
  "/dashboard": { h: "Query", s: "" },
  "/ask": { h: "Query", s: "" },
  "/brain": { h: "Query", s: "" },
  "/graph": { h: "Brain graph", s: "company brain" },
  "/connections": { h: "Connections", s: "tool health" },
  "/connect": { h: "Connect agent", s: "your agent, your bank" },
};

function initials(email: string | null | undefined): string {
  if (!email) return "CA";
  const handle = email.split("@")[0] ?? email;
  const parts = handle.split(/[._-]+/).filter(Boolean);
  const letters = parts.length >= 2 ? parts[0][0] + parts[1][0] : handle.slice(0, 2);
  return letters.toUpperCase();
}

function SensingPill() {
  const { anyStale, anyReady } = useFreshness();
  const label = anyStale ? "needs attention" : anyReady ? "sensing your tools" : "no tools connected";
  return (
    <span className="sensing" data-testid="shell-health-pill" aria-label={`Status: ${label}`}>
      <span className="pulse" aria-hidden="true" />
      {label}
    </span>
  );
}

export default function AppShell() {
  const { user, signOut } = useAuth();
  const { mode, toggleMode } = useThemeMode();
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const title = TITLES[pathname] ?? { h: "ConnectAI", s: "" };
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
        <div className="side-section">Workspace</div>
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.end}
            className={({ isActive }) => "nav-item" + (isActive ? " active" : "")}
          >
            <Icon name={item.icon} size={17} stroke={1.9} />
            <span>{item.label}</span>
          </NavLink>
        ))}
        <div className="side-spacer" />
        <div className="side-foot">
          <div className="avatar" aria-hidden="true">
            {initials(user?.email)}
          </div>
          <div className="who" data-testid="signed-in-user">
            {user?.email ?? "Owner"}
            <small>ConnectAI</small>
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
            <h1>{title.h}</h1>
            {title.s ? <div className="sub">{title.s}</div> : null}
          </div>
          <div className="right">
            <SensingPill />
            <button className="btn btn-ghost" onClick={handleSignOut} type="button">
              Sign out
            </button>
          </div>
        </header>
        <div className="scroll">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
