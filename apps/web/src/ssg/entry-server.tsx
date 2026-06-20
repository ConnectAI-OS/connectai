/**
 * SSG server entry (build-time only, never shipped to the browser).
 *
 * `render(path)` returns the static HTML for ONE public route. It is invoked by
 * scripts/prerender.mjs after `vite build`, once per public path, and the output
 * is injected into dist/<route>/index.html so the initial HTML carries the real
 * page text (SEO + social + LLM crawlers) instead of the SPA loading splash.
 *
 * How this decouples the public routes from the runtime config/auth gate:
 *   - main.tsx boots the live SPA behind a GET /config fetch and then an auth
 *     provider (Firebase/local). At build time there is no backend, so we MUST
 *     NOT go through that gate. Here we instead publish a DEFAULT RuntimeConfig
 *     directly via RuntimeConfigValueProvider (no fetch), and render the route
 *     table through createMemoryRouter with NO auth provider. The public pages
 *     (Marketing/Blog/Docs) only read the runtime config (usePublicGetStartedPath
 *     -> useAuthMode) and local content modules, so they render faithfully. The
 *     guarded group is never matched for a public path, so RequireAuth and the
 *     Firebase SDK are never touched.
 *   - The pages are imported EAGERLY here (not via React.lazy) so renderToString,
 *     which is synchronous, gets the real component rather than a Suspense
 *     fallback. The live SPA keeps its lazy code-split route table (@/routes).
 *   - Browser-only APIs in the pages (window.matchMedia, IntersectionObserver,
 *     localStorage, the agent-demo timers) all run inside effects or behind
 *     typeof guards, and effects do NOT fire during renderToString, so the node
 *     pass renders the settled initial markup without crashing.
 *
 * The default config mirrors RUNTIME_CONFIG_FALLBACK (the cloud Firebase path,
 * which is the production default), so the prerendered "Get started" links point
 * at /signup. At runtime the hydration pass re-reads the real GET /config and
 * re-renders if a self-host deployment reports authMode="local"; this is a
 * benign, expected client update (the link target), not a hydration error.
 *
 * No em dashes (CLAUDE.md).
 */

import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import { createMemoryRouter, RouterProvider, type RouteObject } from "react-router-dom";

import {
  RuntimeConfigValueProvider,
  RUNTIME_CONFIG_FALLBACK,
} from "@/context/RuntimeConfigContext";

import MarketingPage from "@/pages/MarketingPage";
import BlogPage from "@/pages/BlogPage";
import DocsPage from "@/pages/DocsPage";

import { blogPosts } from "@/content/blogPosts";
import { docsLivePagesFlat } from "@/content/docs/docsNav";

// Only the PUBLIC routes are prerendered, and they are wired with eager imports so
// renderToString resolves them synchronously (React.lazy would render a Suspense
// fallback). Any unknown path falls back to the marketing page, mirroring the live
// router's `path: "*"` redirect to "/".
const ssgRoutes: RouteObject[] = [
  { path: "/", element: <MarketingPage /> },
  { path: "/marketing", element: <MarketingPage /> },
  { path: "/blog", element: <BlogPage /> },
  { path: "/blog/:slug", element: <BlogPage /> },
  { path: "/docs", element: <DocsPage /> },
  { path: "/docs/:slug", element: <DocsPage /> },
  { path: "*", element: <MarketingPage /> },
];

// We deliberately do NOT wrap the prerender in the live ThemeModeProvider (MUI
// ThemeProvider + CssBaseline). CssBaseline makes emotion inline a
// `<style data-emotion="css-global">` as the FIRST child of #root during
// renderToString; the client inserts that same global stylesheet into <head> (not
// #root), so including it server-side is a guaranteed hydration mismatch (React
// error #418). The public pages (Marketing/Blog/Docs) use plain CSS-variable
// styling and render NO MUI components, so the only thing they need above the
// router is the RuntimeConfig (for usePublicGetStartedPath). Dropping MUI from the
// prerender keeps the #root markup identical to what the client renders there, so
// hydration is clean. The client still applies the MUI baseline into <head> on
// boot (via ThemeModeProvider in main.tsx); that lives outside #root and so does
// not participate in hydration of the prerendered content.
export function render(path: string): string {
  const router = createMemoryRouter(ssgRoutes, { initialEntries: [path] });

  return renderToString(
    <StrictMode>
      <RuntimeConfigValueProvider config={RUNTIME_CONFIG_FALLBACK}>
        <RouterProvider router={router} />
      </RuntimeConfigValueProvider>
    </StrictMode>,
  );
}

/**
 * The list of public paths to prerender. Index routes are static; the param
 * routes (/blog/:slug, /docs/:slug) are enumerated from the SAME local content
 * the sitemap is built from, so every article and every LIVE (v1) docs page gets
 * its own HTML file.
 *
 * Computed (not hand-listed) so adding a blog post or promoting a docs page to v1
 * is picked up automatically. Imported by scripts/prerender.mjs.
 */
export function listPrerenderPaths(): string[] {
  const paths: string[] = ["/", "/blog", "/docs"];
  for (const post of blogPosts) paths.push(`/blog/${post.slug}`);
  for (const page of docsLivePagesFlat) paths.push(`/docs/${page.slug}`);
  return paths;
}
