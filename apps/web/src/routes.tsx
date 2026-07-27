import { lazy, Suspense } from "react";
import { type RouteObject } from "react-router-dom";
import { Navigate } from "react-router-dom";

import RequireAuth from "@/components/RequireAuth";
import LoginPage from "@/features/auth/LoginPage";
import SignupPage from "@/features/auth/SignupPage";
import ConnectAssistantPage from "@/features/connect/ConnectAssistantPage";
import BrainPage from "@/features/brain/BrainPage";
import ConnectionsPage from "@/features/connections/ConnectionsPage";

// The PUBLIC pages are imported EAGERLY (not via React.lazy). They are
// PRERENDERED to static HTML (src/ssg) with the real component, so the client
// must render the SAME real component synchronously at hydration: a React.lazy
// boundary would render its Suspense fallback on the first (hydration) pass,
// since the chunk has not loaded yet, and that fallback would not match the
// prerendered markup (React hydration error #418). Eager imports remove the
// Suspense boundary so hydration is clean. (These three are the public landing
// surfaces a visitor hits first, so co-locating them in the entry chunk is the
// right trade for correct, content-bearing SSG.)
import MarketingPage from "@/pages/MarketingPage";
import BlogPage from "@/pages/BlogPage";
import DocsPage from "@/pages/DocsPage";

// The brain graph is the FIRST LAZY AUTHED ROUTE. The eager-import rule above
// applies only to the prerendered PUBLIC pages (SSG hydration); /graph renders
// client-only behind RequireAuth, so a Suspense boundary cannot cause a
// hydration mismatch, and the canvas engine stays out of the entry chunk.
const GraphPage = lazy(() => import("@/features/graph/GraphPage"));

/**
 * App route table (M5b: the placeholders are replaced by the real feature pages).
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
 *       - /graph       the Obsidian-style brain graph (lazy chunk; canvas engine).
 *       - /connections the connect + status + health + reconnect surface.
 *       - /connect     connect your own agent (MCP server URL + tokens + status).
 *   - anything else -> redirect to /.
 *
 * This table is the SINGLE SOURCE OF TRUTH for the router. App.tsx wraps it in a
 * createBrowserRouter for the live SPA; the SSG prerender pass (src/ssg) wraps the
 * same table in a createMemoryRouter so the public routes render to static HTML at
 * build time, with no auth provider and no GET /config network call. The public
 * pages (Marketing/Blog/Docs) read nothing that requires a backend, so they
 * prerender faithfully; the guarded group still renders client-only at runtime.
 *
 * No em dashes (CLAUDE.md).
 */
export const routes: RouteObject[] = [
  {
    path: "/",
    element: <MarketingPage />,
  },
  {
    path: "/marketing",
    element: <MarketingPage />,
  },
  {
    path: "/blog",
    element: <BlogPage />,
  },
  {
    path: "/blog/:slug",
    element: <BlogPage />,
  },
  {
    path: "/docs",
    element: <DocsPage />,
  },
  {
    path: "/docs/:slug",
    element: <DocsPage />,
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
      {
        path: "/graph",
        element: (
          <Suspense fallback={null}>
            <GraphPage />
          </Suspense>
        ),
      },
      { path: "/connections", element: <ConnectionsPage /> },
      { path: "/connect", element: <ConnectAssistantPage /> },
    ],
  },
  {
    path: "*",
    element: <Navigate to="/" replace />,
  },
];
