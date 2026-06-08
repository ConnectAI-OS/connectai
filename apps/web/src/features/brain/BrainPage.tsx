/**
 * BrainPage: the query-first Brain surface.
 *
 * The durable knowledge-bank view is intentionally absent here. The page keeps
 * the live POST /query path, shows query as the primary workbench, and moves
 * past chats into a rail that opens only from the history button.
 *
 * PRIVACY: rendered citations stay derived statements and breadcrumb links.
 * No em dashes (CLAUDE.md).
 */

import QueryWorkbench from "@/features/brain/QueryWorkbench";

export default function BrainPage() {
  return <QueryWorkbench showHistory />;
}
