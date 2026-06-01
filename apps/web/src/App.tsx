import { createBrowserRouter } from "react-router-dom";

import HomePage from "@/pages/HomePage";

/**
 * App router. A single `/` route renders the placeholder HomePage; the app
 * shell grows from here as feature pages land.
 */
export const router = createBrowserRouter([
  {
    path: "/",
    element: <HomePage />,
  },
]);
