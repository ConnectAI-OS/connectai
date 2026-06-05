import { lazy, Suspense } from "react";
import { createBrowserRouter, Navigate } from "react-router-dom";

import RequireAuth from "@/components/RequireAuth";
import RequireSubscription from "@/components/RequireSubscription";
import LoginPage from "@/features/auth/LoginPage";
import SignupPage from "@/features/auth/SignupPage";
import ConnectionsPage from "@/features/connections/ConnectionsPage";
import FeedPage from "@/features/feed/FeedPage";
import BrainPage from "@/features/brain/BrainPage";
import BillingPage from "@/features/billing/BillingPage";
import OnboardingPage from "@/features/onboarding/OnboardingPage";

const MarketingPage = lazy(() => import("@/pages/MarketingPage"));

/**
 * App router (M5b: the placeholders are replaced by the real feature pages).
 *
 *   - /             public marketing landing (pricing + supported tools + request-tool form).
 *   - /marketing     public alias for the marketing landing.
 *   - /login         public LoginPage (Firebase emulator sign-in locally).
 *   - /signup        public SignupPage (create account + provision a workspace).
 *   - the guarded group: <RequireAuth/> renders <AppShell/> (with its own
 *     <Outlet/>) when authed, else redirects to /login.
 *       - /dashboard   Feed (the take-action feed: insights + proposals).
 *       - /brain       Brain (knowledge bank + the canonical Query surface).
 *       - /connections the connect + status + health + reconnect surface.
 *       - /ask         retired: redirects to /brain (the Query surface moved there).
 *   - anything else -> redirect to /.
 *
 * No em dashes (CLAUDE.md).
 */
export const router = createBrowserRouter([
  {
    path: "/",
    element: (
      <Suspense fallback={<main className="route-loading">Loading ConnectAI</main>}>
        <MarketingPage />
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
    path: "/signup",
    element: <SignupPage />,
  },
  {
    // Full-screen post-signup connect screen (guards on auth itself, no shell).
    path: "/onboarding",
    element: <OnboardingPage />,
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
          { path: "/brain", element: <BrainPage /> },
          { path: "/connections", element: <ConnectionsPage /> },
          // /ask is retired (the Query surface moved into Brain). Preserve any
          // bookmark by redirecting to the canonical successor, /brain.
          { path: "/ask", element: <Navigate to="/brain" replace /> },
        ],
      },
    ],
  },
  {
    path: "*",
    element: <Navigate to="/" replace />,
  },
]);
