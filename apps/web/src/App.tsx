import { lazy, Suspense } from "react";
import { createBrowserRouter, Navigate } from "react-router-dom";

import RequireAuth from "@/components/RequireAuth";
import LoginPage from "@/features/auth/LoginPage";
import SignupPage from "@/features/auth/SignupPage";
import ConnectAssistantPage from "@/features/connect/ConnectAssistantPage";
import BrainPage from "@/features/brain/BrainPage";
import ConnectionsPage from "@/features/connections/ConnectionsPage";

const MarketingPage = lazy(() => import("@/pages/MarketingPage"));
const BlogPage = lazy(() => import("@/pages/BlogPage"));
const DocsPage = lazy(() => import("@/pages/DocsPage"));

/**
 * App router (M5b: the placeholders are replaced by the real feature pages).
 *
 *   - /             public marketing landing (pricing + supported tools + request-tool form).
 *   - /marketing     public alias for the marketing landing.
 *   - /blog          public blog index.
 *   - /blog/:slug    public blog article.
 *   - /docs          public developer-docs landing (Introduction).
 *   - /docs/:slug    public developer-docs page.
 *   - /login         public LoginPage (Firebase emulator sign-in locally).
 *   - /signup        public SignupPage (create account + provision a workspace,
 *                    then land straight on /connections).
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
    path: "/docs",
    element: (
      <Suspense fallback={<main className="route-loading">Loading ConnectAI docs</main>}>
        <DocsPage />
      </Suspense>
    ),
  },
  {
    path: "/docs/:slug",
    element: (
      <Suspense fallback={<main className="route-loading">Loading ConnectAI docs</main>}>
        <DocsPage />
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
    element: <RequireAuth />,
    children: [
      { path: "/dashboard", element: <Navigate to="/brain" replace /> },
      { path: "/ask", element: <Navigate to="/brain" replace /> },
      { path: "/brain", element: <BrainPage /> },
      { path: "/connections", element: <ConnectionsPage /> },
      { path: "/connect", element: <ConnectAssistantPage /> },
    ],
  },
  {
    path: "*",
    element: <Navigate to="/" replace />,
  },
]);
