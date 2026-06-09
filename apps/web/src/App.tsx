import { lazy, Suspense } from "react";
import { createBrowserRouter, Navigate } from "react-router-dom";

import RequireAuth from "@/components/RequireAuth";
import RequireSubscription from "@/components/RequireSubscription";
import LoginPage from "@/features/auth/LoginPage";
import SignupPage from "@/features/auth/SignupPage";
import ConnectAssistantPage from "@/features/connect/ConnectAssistantPage";
import BrainPage from "@/features/brain/BrainPage";
import BillingPage from "@/features/billing/BillingPage";
import ConnectionsPage from "@/features/connections/ConnectionsPage";
import OnboardingPage from "@/features/onboarding/OnboardingPage";

const MarketingPage = lazy(() => import("@/pages/MarketingPage"));
const BlogPage = lazy(() => import("@/pages/BlogPage"));

/**
 * App router (M5b: the placeholders are replaced by the real feature pages).
 *
 *   - /             public marketing landing (pricing + supported tools + request-tool form).
 *   - /marketing     public alias for the marketing landing.
 *   - /blog          public blog index.
 *   - /blog/:slug    public blog article.
 *   - /login         public LoginPage (Firebase emulator sign-in locally).
 *   - /signup        public SignupPage (create account + provision a workspace).
 *   - the guarded group: <RequireAuth/> renders <AppShell/> (with its own
 *     <Outlet/>) when authed, else redirects to /login.
 *       - /dashboard   legacy redirect to /brain (the query-only Brain workbench).
 *       - /ask         legacy redirect to /brain (the query-only Brain workbench).
 *       - /brain       Brain (the query-only workbench over the read paths).
 *       - /connections the connect + status + health + reconnect surface.
 *       - /connect     connect your own agent (MCP server URL + tokens + status).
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
    path: "/blog",
    element: (
      <Suspense fallback={<main className="route-loading">Loading ConnectAI blog</main>}>
        <BlogPage />
      </Suspense>
    ),
  },
  {
    path: "/blog/:slug",
    element: (
      <Suspense fallback={<main className="route-loading">Loading ConnectAI blog</main>}>
        <BlogPage />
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
          { path: "/dashboard", element: <Navigate to="/brain" replace /> },
          { path: "/ask", element: <Navigate to="/brain" replace /> },
          { path: "/brain", element: <BrainPage /> },
          { path: "/connections", element: <ConnectionsPage /> },
          { path: "/connect", element: <ConnectAssistantPage /> },
        ],
      },
    ],
  },
  {
    path: "*",
    element: <Navigate to="/" replace />,
  },
]);
