/**
 * AppShell: the authed application chrome, rebuilt to the Claude Design handoff
 * (cobrain-design-system web-app kit). A bespoke `.app` grid: a branded sidebar
 * (workspace nav with line icons + a user footer + the light/dark toggle) and a
 * main column (a topbar with the surface title + a "sensing" pulse over a
 * scrolling outlet).
 *
 * The nav is the handoff's three surfaces (Feed / Brain / Connections). Ask is
 * reached at /ask until it merges into Brain as a Query segment (Phase 3). The
 * topbar quick-ask box and the Brain Workbench overlay are retired here and
 * reconciled later.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useRef } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";

import connectaiMark from "@/assets/connectai-mark.svg";
import { Icon, type IconName } from "@/components/icons";
import { useAuth } from "@/context/AuthContext";
import { useThemeMode } from "@/context/ThemeModeContext";
import { useAsync } from "@/hooks/useAsync";
import { useFreshness, type FreshnessState } from "@/hooks/useFreshness";
import { listInsights } from "@/services/generated/api-client";

type NavCounts = { dashboard: number | null; connections: number | null };
type NavItem = { to: string; label: string; icon: IconName; end?: boolean; countKey?: keyof NavCounts };

const NAV: ReadonlyArray<NavItem> = [
  { to: "/dashboard", label: "Take-action feed", icon: "inbox", end: true, countKey: "dashboard" },
  { to: "/brain", label: "Brain", icon: "brain" },
  { to: "/connections", label: "Connections", icon: "plug", countKey: "connections" },
];

// Topbar title + mono subtitle per surface (handoff copy).
const TITLES: Record<string, { h: string; s: string }> = {
  "/dashboard": { h: "Take-action feed", s: "what i noticed and what i'd do" },
  "/ask": { h: "Ask", s: "query and reflection" },
  "/brain": { h: "Brain", s: "knowledge bank and query" },
  "/connections": { h: "Connections", s: "tool health" },
  "/billing": { h: "Billing", s: "subscription" },
};

function initials(email: string | null | undefined): string {
  if (!email) return "CA";
  const handle = email.split("@")[0] ?? email;
  const parts = handle.split(/[._-]+/).filter(Boolean);
  const letters = parts.length >= 2 ? parts[0][0] + parts[1][0] : handle.slice(0, 2);
  return letters.toUpperCase();
}

function SensingPill({ freshness }: { freshness: FreshnessState }) {
  const { anyStale, anyReady } = freshness;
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

  // Live nav counts (C1). The feed badge is the open-insight count; the
  // connections badge is how many sources are linked (not NOT_CONNECTED). Both
  // come from data the app already fetches: listInsights + the freshness hook's
  // connections (so the sidebar does not double-fetch /connections).
  const freshness = useFreshness();
  const insights = useAsync((signal) => listInsights({ status: "open" }, { signal }), []);
  // The shell does NOT remount on navigation (it wraps the Outlet), so the counts
  // would otherwise be frozen at first mount. Refetch on every surface change so a
  // mutation made on one surface (approve an insight, connect a tool) is reflected
  // the moment the owner navigates, keeping the badges live.
  const firstNav = useRef(true);
  useEffect(() => {
    if (firstNav.current) {
      firstNav.current = false;
      return;
    }
    insights.reload();
    freshness.reload();
  }, [pathname]);
  const openInsightCount = insights.data?.insights.length ?? 0;
  const linkedCount = freshness.connections.filter((c) => c.status !== "NOT_CONNECTED").length;
  // B2: total episodes ingested across sources ("threads scanned"), summed from
  // the per-connection counts the freshness hook already carries.
  const threadsScanned = freshness.connections.reduce((sum, c) => sum + (c.episodeCount ?? 0), 0);
  const counts: NavCounts = {
    dashboard: openInsightCount > 0 ? openInsightCount : null,
    connections: linkedCount > 0 ? linkedCount : null,
  };

  const title = TITLES[pathname] ?? { h: "ConnectAI", s: "" };

  const handleSignOut = async () => {
    await signOut();
    navigate("/login", { replace: true });
  };

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="side-brand">
          <img src={connectaiMark} alt="" />
          <span className="wm">
            Connect<b>AI</b>
          </span>
        </div>
        <div className="side-section">Workspace</div>
        {NAV.map((item) => {
          const count = item.countKey ? counts[item.countKey] : null;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => "nav-item" + (isActive ? " active" : "")}
            >
              <Icon name={item.icon} size={17} stroke={1.9} />
              <span>{item.label}</span>
              {count ? (
                <span className="ct" data-testid={`nav-count-${item.countKey}`}>
                  {count}
                </span>
              ) : null}
            </NavLink>
          );
        })}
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
            {threadsScanned > 0 ? (
              <span className="mono scanned" data-testid="topbar-threads-scanned">
                {threadsScanned.toLocaleString()} scanned
              </span>
            ) : null}
            <SensingPill freshness={freshness} />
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
