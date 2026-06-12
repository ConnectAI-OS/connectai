// GitHub demo seed: AsterOps issues + PRs parsed by the REAL github transport/connector via a synthetic
// fetch. Carries the SSO fix PR (author Ravi, references the enterprise SSO work that gates the Acme
// renewal + mobile launch) and the mobile-launch issue. No em dashes (CLAUDE.md).
import { ok, type AppResult } from "@connectai/result";
import { GitHubConnector } from "@connectai/connections";
import { createGitHubTransport } from "../../../../packages/connections/src/connectors/github/transport.js";
import type { LakeRecord } from "@connectai/connectors-core";

import type { DemoConnectorSeed } from "../framework.js";
import { buildSyntheticFetch, pathIs, pathMatches, type SyntheticRoute } from "../synthetic-fetch.js";
import { PEOPLE, daysAgoIso } from "../fixtures/asterops.js";

const REPO = "asterops/app";
const author = (p: { name: string; email: string }) => ({ id: 1, node_id: `gh_user_${p.email}`, login: p.name.split(" ")[0]?.toLowerCase() });

const ISSUES = [
  {
    id: 9001,
    node_id: "gh_issue_mobile",
    number: 42,
    state: "open",
    title: "Mobile launch tracking issue",
    body: "Tracking the Q4 mobile app launch. Blocked by the enterprise SSO fix (#43) and final QA.",
    html_url: `https://github.com/${REPO}/issues/42`,
    created_at: daysAgoIso(6),
    updated_at: daysAgoIso(3),
    closed_at: null,
    comments: 2,
    labels: [{ name: "mobile" }],
    user: author(PEOPLE.pm),
    assignees: [author(PEOPLE.pm)],
  },
];

const PULLS = [
  {
    id: 9100,
    node_id: "gh_pr_sso",
    number: 43,
    state: "open",
    title: "Fix enterprise SSO (SAML) login",
    body:
      "Implements the enterprise SSO fix (SAML + SCIM). Unblocks the Acme Robotics renewal and the mobile launch. " +
      "Refs ENG-101.",
    html_url: `https://github.com/${REPO}/pull/43`,
    created_at: daysAgoIso(2),
    updated_at: daysAgoIso(1),
    closed_at: null,
    merged_at: null,
    draft: false,
    comments: 3,
    review_comments: 1,
    commits: 4,
    additions: 320,
    deletions: 40,
    changed_files: 9,
    user: author(PEOPLE.eng),
    assignees: [author(PEOPLE.eng)],
    requested_reviewers: [author(PEOPLE.cto)],
  },
];

const REPO_ROW = { id: 1, node_id: "gh_repo_app", full_name: REPO, archived: false, disabled: false };

function routes(): SyntheticRoute[] {
  return [
    // GitHub App installation tokens list repos here (the default); OAuth user tokens use /user/repos.
    { match: pathIs("GET", "/installation/repositories"), respond: () => ({ total_count: 1, repositories: [REPO_ROW] }) },
    { match: pathIs("GET", "/user/repos"), respond: () => [REPO_ROW] },
    { match: pathMatches("GET", /^\/repos\/[^/]+\/[^/]+\/issues$/), respond: () => ISSUES },
    { match: pathMatches("GET", /^\/repos\/[^/]+\/[^/]+\/pulls$/), respond: () => PULLS },
  ];
}

export const githubSeed: DemoConnectorSeed = {
  connectorKey: "github",
  async read({ workspaceId, providerAccountId }) {
    const connector = new GitHubConnector({
      client: createGitHubTransport({
        getInstallationToken: async (): Promise<AppResult<string>> => ok("ghs_stub"),
        fetcher: buildSyntheticFetch(routes()),
      }),
    });
    const result = await connector.read({ kind: "issue.item", workspaceId, providerAccountId });
    if (!result.ok) throw new Error(`github read failed: ${JSON.stringify(result.error)}`);
    return result.data.records as readonly LakeRecord[];
  },
};
