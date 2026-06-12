// Notion demo seed: AsterOps docs parsed by the REAL notion transport/connector via a synthetic fetch.
// Carries the Mobile App Launch spec, the Enterprise SSO design (links Acme), the Nimbus security
// questionnaire, and the Website redesign brief. No em dashes (CLAUDE.md).
import { NotionConnector } from "@connectai/connections";
import { createNotionTransport } from "../../../../packages/connections/src/connectors/notion/transport.js";
import type { LakeRecord } from "@connectai/connectors-core";

import type { DemoConnectorSeed } from "../framework.js";
import { buildSyntheticFetch, pathIs, pathMatches, type SyntheticRoute } from "../synthetic-fetch.js";
import { daysAgoIso } from "../fixtures/asterops.js";

interface PageSpec {
  id: string;
  daysAgo: number;
  title: string;
  paragraphs: string[];
}

const PAGES: PageSpec[] = [
  {
    id: "pg_mobile_spec",
    daysAgo: 3,
    title: "Mobile App Launch spec",
    paragraphs: [
      "Vision: ship a best-in-class mobile experience for AsterOps in Q4, with a November beta.",
      "Open blockers: the enterprise SSO bug (owned by Ravi) and final QA. The launch is gated on SSO landing first.",
      "Goal: 10,000 downloads in the first month and a clean onboarding flow.",
    ],
  },
  {
    id: "pg_sso_design",
    daysAgo: 5,
    title: "Enterprise SSO design",
    paragraphs: [
      "Design for enterprise SSO (SAML + SCIM). This is a hard requirement for the Acme Robotics renewal and is " +
      "also blocking the mobile launch.",
      "Owner: Ravi. Status: in progress, targeted to land within a week so the Acme renewal can proceed.",
    ],
  },
  {
    id: "pg_nimbus_security",
    daysAgo: 8,
    title: "Nimbus security questionnaire",
    paragraphs: [
      "Tracking the Nimbus Logistics security review: SOC2 report, data retention policy, and SSO support details.",
      "Owner: Devon. Needed before Nimbus will sign the new-business deal.",
    ],
  },
  {
    id: "pg_web_redesign",
    daysAgo: 12,
    title: "Website redesign brief",
    paragraphs: [
      "Reimagine the AsterOps marketing website: bold, clear, conversion-driven. WCAG AA minimum.",
      "Goal: trial conversion up 30% and a Lighthouse score above 90.",
    ],
  },
];

function searchResults(): unknown {
  return {
    object: "list",
    results: PAGES.map((p) => ({
      object: "page",
      id: p.id,
      created_by: { object: "user", id: "u_author" },
      last_edited_by: { object: "user", id: "u_author" },
      last_edited_time: daysAgoIso(p.daysAgo),
      url: `https://www.notion.so/${p.id}`,
      properties: { Name: { type: "title", title: [{ plain_text: p.title }] } },
    })),
    has_more: false,
    next_cursor: null,
  };
}

function blocksFor(pageId: string): unknown {
  const page = PAGES.find((p) => p.id === pageId);
  const results = (page?.paragraphs ?? []).map((text, i) => ({
    object: "block",
    id: `${pageId}_b${i}`,
    type: "paragraph",
    has_children: false,
    paragraph: { rich_text: [{ type: "text", plain_text: text }] },
  }));
  return { object: "list", results, has_more: false, next_cursor: null };
}

function routes(): SyntheticRoute[] {
  return [
    { match: pathIs("POST", "/v1/search"), respond: () => searchResults() },
    {
      match: pathMatches("GET", /^\/v1\/blocks\/[^/]+\/children$/),
      respond: (req) => {
        const pageId = req.url.pathname.split("/")[3] ?? "";
        return blocksFor(pageId);
      },
    },
    { match: pathIs("GET", "/v1/users/me"), respond: () => ({ object: "user", id: "u_bot", bot: { workspace_name: "AsterOps" } }) },
  ];
}

export const notionSeed: DemoConnectorSeed = {
  connectorKey: "notion",
  provider: "NOTION",
  async read({ workspaceId, providerAccountId }) {
    const connector = new NotionConnector({
      client: createNotionTransport({ token: "secret_stub", fetcher: buildSyntheticFetch(routes()) }),
    });
    const result = await connector.read({ kind: "document", workspaceId, providerAccountId });
    if (!result.ok) throw new Error(`notion read failed: ${JSON.stringify(result.error)}`);
    return result.data.records as readonly LakeRecord[];
  },
};
