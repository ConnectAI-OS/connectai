import { createBrowserRouter } from "react-router-dom";

import { routes } from "@/routes";

/**
 * The live SPA router. The route table itself lives in @/routes (shared with the
 * SSG prerender pass, which mirrors it through createMemoryRouter). See @/routes
 * for the per-path documentation.
 *
 * No em dashes (CLAUDE.md).
 */
export const router = createBrowserRouter(routes);
