/**
 * App router (self-host console, S6 scaffold).
 *
 *   - /login        public local-auth LoginPage (POST /auth/local/login).
 *   - the guarded group: <RequireAuth/> renders <AppShell/> (with its own
 *     <Outlet/>) when authed, else redirects to /login.
 *       - /          HomeRedirect: reads GET /bootstrap/status to land on Setup
 *                    (unconfigured) or Health (configured).
 *       - /setup        the first-run wizard (placeholder, S7).
 *       - /health       the component health dashboard (placeholder, S8).
 *       - /connections  the connect-everything flow (placeholder, S8).
 *       - /ask          the Ask query bar (placeholder, S8).
 *       - /settings      day-2 config editing (placeholder).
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
import {
  SetupPage,
  HealthPage,
  ConnectionsPage,
  AskPage,
  SettingsPage,
} from "@/pages";

export const routes = [
  {
    path: "/login",
    element: <LoginPage />,
  },
  {
    element: <RequireAuth />,
    children: [
      { index: true, element: <HomeRedirect /> },
      { path: "setup", element: <SetupPage /> },
      { path: "health", element: <HealthPage /> },
      { path: "connections", element: <ConnectionsPage /> },
      { path: "ask", element: <AskPage /> },
      { path: "settings", element: <SettingsPage /> },
    ],
  },
  {
    path: "*",
    element: <Navigate to="/" replace />,
  },
];

export const router = createBrowserRouter(routes);
