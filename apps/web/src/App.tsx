import { createBrowserRouter, Navigate } from "react-router-dom";

import RequireAuth from "@/components/RequireAuth";
import LoginPage from "@/features/auth/LoginPage";
import ConnectionsPage from "@/features/connections/ConnectionsPage";
import {
  FeedPlaceholder,
  AskPlaceholder,
  BrainPlaceholder,
} from "@/features/placeholders/Placeholders";

/**
 * App router (M5a).
 *
 *   - /login         public LoginPage (Firebase emulator sign-in locally).
 *   - the guarded group: <RequireAuth/> renders <AppShell/> (with its own
 *     <Outlet/>) when authed, else redirects to /login.
 *       - /            Feed (M5b placeholder)
 *       - /ask         Ask  (M5b placeholder)
 *       - /brain       Brain (M5b placeholder)
 *       - /connections the live M5a connect + status surface
 *   - anything else -> redirect to /.
 *
 * No em dashes (CLAUDE.md).
 */
export const router = createBrowserRouter([
  {
    path: "/login",
    element: <LoginPage />,
  },
  {
    element: <RequireAuth />,
    children: [
      { path: "/", element: <FeedPlaceholder /> },
      { path: "/ask", element: <AskPlaceholder /> },
      { path: "/brain", element: <BrainPlaceholder /> },
      { path: "/connections", element: <ConnectionsPage /> },
    ],
  },
  {
    path: "*",
    element: <Navigate to="/" replace />,
  },
]);
