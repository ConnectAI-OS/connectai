// Section 3: agents that completed OAuth (from McpConsent via GET /connected-agents),
// with revoke. Owns its own load/error/empty state so a failure here never touches the
// static sections. Refetch-on-window-focus is the connect-confirmation: when the owner
// tabs back from approving in their client, the new agent appears without a manual reload.
import { useCallback, useEffect, useState } from "react";

import { apiRequest } from "@/services/api";

interface Agent {
  clientId: string;
  clientName: string | null;
  scope: string;
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  readCount: number;
}

function when(iso: string | null): string {
  if (!iso) return "never";
  return new Date(iso).toLocaleString();
}

export function ConnectedAgents() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<{ agents: Agent[] }>("/connected-agents", { method: "GET" });
      setAgents(res.agents);
      setError(null);
    } catch {
      // A soft, fixed notice: never surface the raw "Request failed with status N"
      // string (the scary banner this reframe removes). Action errors below still
      // show the real message, where the detail is actionable.
      setError("Could not load connected agents.");
    }
  }, []);

  useEffect(() => {
    void load();
    // Connect-confirmation: re-check when the window regains focus (the owner just
    // approved OAuth in another window/app). Cheap, no polling infrastructure.
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  const revoke = async (clientId: string) => {
    try {
      await apiRequest(`/connected-agents/${encodeURIComponent(clientId)}/revoke`, { method: "POST" });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not revoke agent.");
    }
  };

  return (
    <section className="onb-card">
      <h2>Connected agents</h2>
      {error ? (
        <div className="pending" role="status">
          <span className="txt">{error}</span>
        </div>
      ) : agents.length === 0 ? (
        <p className="muted">Agents you connect will appear here once they sign in.</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {agents.map((a) => (
            <li key={a.clientId} style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 0", borderTop: "1px solid var(--line)" }}>
              <span style={{ flex: 1 }}>
                <strong>{a.clientName ?? a.clientId}</strong>
                <small style={{ display: "block", color: "var(--fg-subtle)" }}>
                  {a.readCount} read{a.readCount === 1 ? "" : "s"}, last {when(a.lastUsedAt)}
                  {a.revokedAt ? " - revoked" : ""}
                </small>
              </span>
              {a.revokedAt ? null : (
                <button className="btn btn-ghost" type="button" onClick={() => void revoke(a.clientId)}>
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
