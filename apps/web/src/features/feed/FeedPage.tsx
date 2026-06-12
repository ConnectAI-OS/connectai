/**
 * FeedPage: the take-action feed (the authed /dashboard landing), rebuilt to the
 * Claude Design handoff.
 *
 * Fetches GET /insights?status=open + GET /proposals?status=PENDING and renders
 * one ranked stream of kit `.insight` cards: each PENDING proposal joined to its
 * insight (observe + draft + approve/edit/reject) first, then the read-only
 * insights behind them. A stale source surfaces a reconnect banner (REQ-S2).
 *
 * No em dashes (CLAUDE.md).
 */

import { useState } from "react";
import { Link as RouterLink } from "react-router-dom";

import connectaiMark from "@/assets/connectai-mark.svg";
import InsightCard from "@/features/feed/InsightCard";
import LearnedPreferencesPanel from "@/features/feed/LearnedPreferencesPanel";
import { useAsync } from "@/hooks/useAsync";
import { useFreshness, providerLabel } from "@/hooks/useFreshness";
import { listInsights, listProposals } from "@/services/generated/api-client";
import type { Insights, Proposals } from "@/services/generated/api-types";

type Insight = Insights["insights"][number];
type Proposal = Proposals["proposals"][number];

function syntheticInsight(proposal: Proposal): Insight {
  return {
    id: `syn_${proposal.id}`,
    insightType: proposal.actionType,
    observation: "A drafted action is ready for your approval.",
    rationale: "Surfaced from a connected source.",
    confidence: 0.8,
    relatedEntityId: null,
    createdAt: proposal.createdAt,
    dismissedAt: null,
    actionable: true,
    hasPendingProposal: true,
  };
}

export default function FeedPage() {
  const insights = useAsync((signal) => listInsights({ status: "open" }, { signal }), []);
  const proposals = useAsync((signal) => listProposals({ status: "PENDING" }, { signal }), []);
  const freshness = useFreshness();
  const [error, setError] = useState<string | null>(null);

  const reloadFeed = () => {
    insights.reload();
    proposals.reload();
    freshness.reload();
  };

  const loading = insights.loading || proposals.loading;
  const insightRows = insights.data?.insights ?? [];
  const proposalRows = proposals.data?.proposals ?? [];

  const insightById = new Map(insightRows.map((i) => [i.id, i]));
  const used = new Set<string>();
  const actionable = proposalRows.map((proposal) => {
    const insight = proposal.insightId ? insightById.get(proposal.insightId) : undefined;
    if (insight) used.add(insight.id);
    return { proposal, insight: insight ?? syntheticInsight(proposal) };
  });
  const readOnly = insightRows.filter((i) => !used.has(i.id));
  const isEmpty = !loading && actionable.length === 0 && readOnly.length === 0;

  return (
    <div className="page">
      {error ? (
        <div className="pending" role="alert" data-testid="feed-error-toast" style={{ marginBottom: 16 }}>
          <span className="txt">{error}</span>
          <button className="btn btn-ghost" onClick={() => setError(null)} type="button">
            Dismiss
          </button>
        </div>
      ) : null}

      {freshness.anyStale ? (
        <div className="pending" data-testid="feed-stale-banner">
          <span className="txt">
            <b>{freshness.staleProviders.map(providerLabel).join(", ")} needs attention.</b> This feed may
            not reflect the latest from that source.
          </span>
          <RouterLink className="btn btn-secondary" to="/connections">
            Reconnect
          </RouterLink>
        </div>
      ) : null}

      <LearnedPreferencesPanel />

      {loading ? (
        <div className="feed" data-testid="feed-loading">
          <div className="feed-day">Today</div>
          <div className="insight" style={{ height: 132 }} />
          <div className="insight" style={{ height: 132 }} />
        </div>
      ) : isEmpty ? (
        <div className="empty" data-testid="feed-empty">
          <img className="mark" src={connectaiMark} alt="" />
          <h3>All clear.</h3>
          <p>ConnectAI is watching your tools and will surface anything that needs you.</p>
        </div>
      ) : (
        <div className="feed" data-testid="feed-stream">
          <div className="feed-day">Today</div>
          {actionable.map(({ proposal, insight }) => (
            <InsightCard
              key={proposal.id}
              insight={insight}
              proposal={proposal}
              onChanged={reloadFeed}
              onError={setError}
            />
          ))}
          {readOnly.map((insight) => (
            <InsightCard key={insight.id} insight={insight} onChanged={reloadFeed} onError={setError} />
          ))}
        </div>
      )}
    </div>
  );
}
