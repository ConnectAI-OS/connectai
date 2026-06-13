/**
 * App router (self-host console, S6 scaffold).
 *
 *   - /login        public local-auth LoginPage (POST /auth/local/login).
 *   - /setup        the PUBLIC first-run wizard (S7). It is OUTSIDE RequireAuth on
 *                   purpose: a fresh, unconfigured instance has NO operator yet, so the
 *                   bootstrap step (authRequired:false) must be reachable without a
 *                   session. The wizard auto-logs-in after provisioning the admin, so its
 *                   later (inference) steps run authenticated. Once configured + authed it
 *                   forwards to /health.
 *   - the guarded group: <RequireAuth/> renders <AppShell/> (with its own
 *     <Outlet/>) when authed, else redirects to /login.
 *       - /          HomeRedirect: reads GET /bootstrap/status to land on Setup
 *                    (unconfigured) or Health (configured).
 *       - /health       the component health dashboard (placeholder, S8).
 *       - /connections  the connect-everything flow (placeholder, S8).
 *       - /ask          the Ask query bar (placeholder, S8).
 *       - /agents        mint/revoke read-only agent tokens for POST /mcp (S11).
 *       - /settings      day-2 config editing (placeholder).
 *       - /license       self-host license import + entitlement state (CON-34 / CON-53).
 *   - anything else -> redirect to /.
 *
 * REQ-U5 / C-4: there are deliberately NO marketing, pricing, signup, or billing
 * routes. The route table here is the contract a test asserts against.
 *
 * No em dashes (CLAUDE.md).
 */

import { createBrowserRouter, Navigate } from "react-router-dom";

import RequireAuth from "@/components/RequireAuth";
import HomeRedirect from "@/components/HomeRedirect";
import LoginPage from "@/features/auth/LoginPage";
import SetupWizard from "@/features/setup/SetupWizard";
import {
  HealthPage,
  ConnectionsPage,
  AskPage,
  AgentTokensPage,
  SettingsPage,
  LicensePage,
} from "@/pages";

export const routes = [
  {
    path: "/login",
    element: <LoginPage />,
  },
  // PUBLIC: the first-run wizard must be reachable on a fresh instance with no operator
  // (the bootstrap step is authRequired:false). It self-gates internally on bootstrap/status
  // + auth and auto-logs-in after provisioning the admin (S7).
  {
    path: "/setup",
    element: <SetupWizard />,
  },
  {
    element: <RequireAuth />,
    children: [
      { index: true, element: <HomeRedirect /> },
      { path: "health", element: <HealthPage /> },
      { path: "connections", element: <ConnectionsPage /> },
      { path: "ask", element: <AskPage /> },
      { path: "agents", element: <AgentTokensPage /> },
      { path: "settings", element: <SettingsPage /> },
      { path: "license", element: <LicensePage /> },
    ],
  },
  {
    path: "*",
    element: <Navigate to="/" replace />,
  },
];

export const router = createBrowserRouter(routes);
