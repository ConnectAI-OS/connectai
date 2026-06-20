import { type RouteObject } from "react-router-dom";
import { Navigate } from "react-router-dom";

import RequireAuth from "@/components/RequireAuth";
import RequireSubscription from "@/components/RequireSubscription";
import LoginPage from "@/features/auth/LoginPage";
import SignupPage from "@/features/auth/SignupPage";
import ConnectAssistantPage from "@/features/connect/ConnectAssistantPage";
import BrainPage from "@/features/brain/BrainPage";
import ConnectionsPage from "@/features/connections/ConnectionsPage";
import BillingPage from "@/features/billing/BillingPage";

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
 *       - /billing     the paywall + subscription management surface. Authed but
 *                      NOT subscription-gated (an unentitled workspace must reach
 *                      it to pay): POST /billing/checkout -> Stripe Checkout.
 *       - <RequireSubscription/> wraps the core app: in cloud mode it routes an
 *         unentitled workspace to /billing; in self-host it is a no-op.
 *           - /dashboard   legacy redirect to /brain (the query-only Brain workbench).
 *           - /ask         legacy redirect to /brain (the query-only Brain workbench).
 *           - /brain       Brain (the query-only workbench over the read paths).
 *           - /connections the connect + status + health + reconnect surface.
 *           - /connect     connect your own agent (MCP server URL + tokens + status).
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
      // Authed but NOT subscription-gated: the billing/paywall surface must stay
      // reachable so an unentitled (or brand-new) workspace can actually pay.
      { path: "/billing", element: <BillingPage /> },
      // The core SaaS app, gated behind an active/trialing subscription in cloud
      // mode (RequireSubscription routes an unentitled user to /billing). In
      // self-host mode the guard is a no-op (license-governed, not Stripe).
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
];
