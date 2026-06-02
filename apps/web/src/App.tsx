import { createBrowserRouter } from "react-router-dom";
import { lazy, Suspense } from "react";

import HomePage from "@/pages/HomePage";

const MarketingPage = lazy(() => import("@/pages/MarketingPage"));

/**
 * App router. `/` is the product shell, `/marketing` is the brand site surface.
 */
export const router = createBrowserRouter([
  {
    path: "/",
    element: <HomePage />,
  },
  {
    path: "/marketing",
    element: (
      <Suspense fallback={<main className="route-loading">Loading CoBrain</main>}>
        <MarketingPage />
      </Suspense>
    ),
  },
]);
