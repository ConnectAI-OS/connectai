import { lazy, Suspense } from "react";
import { createBrowserRouter, Navigate } from "react-router-dom";

import RequireAuth from "@/components/RequireAuth";
import RequireSubscription from "@/components/RequireSubscription";
import LoginPage from "@/features/auth/LoginPage";
import ConnectionsPage from "@/features/connections/ConnectionsPage";
import FeedPage from "@/features/feed/FeedPage";
import AskPage from "@/features/ask/AskPage";
import BrainPage from "@/features/brain/BrainPage";
import BillingPage from "@/features/billing/BillingPage";

const MarketingHomePage = lazy(() => import("@/pages/MarketingHomePage"));
const MarketingPage = lazy(() => import("@/pages/MarketingPage"));

/**
 * App router (M5b: the placeholders are replaced by the real feature pages).
 *
 *   - /             public simple marketing home.
 *   - /marketing2    public alias for the simple marketing home.
 *   - /marketing     public complex brand site surface.
 *   - /login         public LoginPage (Firebase emulator sign-in locally).
 *   - the guarded group: <RequireAuth/> renders <AppShell/> (with its own
 *     <Outlet/>) when authed, else redirects to /login.
 *       - /dashboard   Feed (the take-action feed: insights + proposals).
 *       - /ask         Ask  (the query/chat surface: cited, freshness-stamped).
 *       - /brain       Brain (entities / facts / summaries over the read paths).
 *       - /connections the connect + status + health + reconnect surface.
 *   - anything else -> redirect to /.
 *
 * No em dashes (CLAUDE.md).
 */
export const router = createBrowserRouter([
  {
    path: "/",
    element: (
      <Suspense fallback={<main className="route-loading">Loading ConnectAI</main>}>
        <MarketingHomePage />
      </Suspense>
    ),
  },
  {
    path: "/marketing2",
    element: (
      <Suspense fallback={<main className="route-loading">Loading ConnectAI</main>}>
        <MarketingHomePage />
      </Suspense>
    ),
  },
  {
    path: "/marketing",
    element: (
      <Suspense fallback={<main className="route-loading">Loading ConnectAI</main>}>
        <MarketingPage />
      </Suspense>
    ),
  },
  {
    path: "/login",
    element: <LoginPage />,
  },
  {
    element: <RequireAuth />,
    children: [
      // /billing sits OUTSIDE RequireSubscription so an unentitled / brand-new
      // workspace can always reach the paywall to subscribe.
      { path: "/billing", element: <BillingPage /> },
      // The core surface is gated: RequireSubscription redirects to /billing
      // unless the workspace is active/trialing.
      {
        element: <RequireSubscription />,
        children: [
          { path: "/dashboard", element: <FeedPage /> },
          { path: "/ask", element: <AskPage /> },
          { path: "/brain", element: <BrainPage /> },
          { path: "/connections", element: <ConnectionsPage /> },
        ],
      },
    ],
  },
  {
    path: "*",
    element: <Navigate to="/" replace />,
  },
]);
