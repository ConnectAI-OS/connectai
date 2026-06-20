/**
 * SSG prerender guard (CON SSG).
 *
 * Locks in the two invariants the build-time prerendering relies on:
 *   1. render(path) returns real, content-bearing HTML for each public route
 *      (the marketing hero, the blog index heading, a docs page) rather than the
 *      SPA loading splash.
 *   2. That prerendered HTML hydrates CLEANLY against the live client tree (the
 *      ThemeModeProvider + AuthProvider + browser RouterProvider that main.tsx
 *      mounts). A regression that reintroduces a Suspense/lazy boundary on a
 *      public route, or a server/client render branch, would fire a React
 *      hydration error here.
 *
 * No em dashes (CLAUDE.md).
 */

import { describe, it, expect, vi } from "vitest";
import { StrictMode } from "react";
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";

import { render, listPrerenderPaths } from "@/ssg/entry-server";
import { ThemeModeProvider } from "@/context/ThemeModeContext";
import {
  RuntimeConfigValueProvider,
  RUNTIME_CONFIG_FALLBACK,
} from "@/context/RuntimeConfigContext";
import { AuthProvider } from "@/context/AuthContext";
import { router } from "@/App";

describe("ssg entry-server", () => {
  it("prerenders real content for the public routes", () => {
    expect(render("/")).toContain("Make your company queryable in");
    expect(render("/blog")).toContain("Ideas for the self-improving company");
    expect(render("/docs")).toContain("Introduction");
    // None of them is the SPA splash.
    for (const path of ["/", "/blog", "/docs"]) {
      expect(render(path)).not.toContain("route-loading");
    }
  });

  it("enumerates the index + every blog and live-docs param route", () => {
    const paths = listPrerenderPaths();
    expect(paths).toContain("/");
    expect(paths).toContain("/blog");
    expect(paths).toContain("/docs");
    // The param routes are derived from local content (the sitemap source).
    expect(paths.some((p) => p.startsWith("/blog/"))).toBe(true);
    expect(paths).toContain("/docs/introduction");
  });

  it("prerendered markup hydrates cleanly against the live client tree", async () => {
    const html = render("/");
    const container = document.createElement("div");
    container.setAttribute("id", "root");
    container.innerHTML = html;
    document.body.appendChild(container);

    const errors: string[] = [];
    const spy = vi
      .spyOn(console, "error")
      .mockImplementation((...args) => errors.push(args.map(String).join(" ")));

    // Mirror main.tsx's client tree (firebase mode is the default).
    await act(async () => {
      hydrateRoot(
        container,
        <StrictMode>
          <ThemeModeProvider>
            <RuntimeConfigValueProvider config={RUNTIME_CONFIG_FALLBACK}>
              <AuthProvider>
                <RouterProvider router={router} />
              </AuthProvider>
            </RuntimeConfigValueProvider>
          </ThemeModeProvider>
        </StrictMode>,
      );
    });

    spy.mockRestore();
    const hydrationErrors = errors.filter((e) =>
      /hydrat|did not match|server rendered HTML/i.test(e),
    );
    expect(hydrationErrors).toEqual([]);

    document.body.removeChild(container);
  });
});
