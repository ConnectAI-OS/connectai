// Section 3: agents that completed OAuth (from McpConsent via GET /connected-agents),
// with revoke. Owns its own load/error/empty state so a failure here never touches the
// static sections. Refetch-on-window-focus is the connect-confirmation: when the owner
// tabs back from approving in their client, the new agent appears without a manual reload.
// No em dashes (CLAUDE.md).
import { useCallback, useEffect, useRef, useState } from "react";

import { apiRequest } from "@/services/api";
import { when } from "@/features/connect/format";

interface Agent {
  clientId: string;
  clientName: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  readCount: number;
}

export function ConnectedAgents() {
  const [agents, setAgents] = useState<Agent[]>([]);
  // Load failure (no data to show) vs action failure (revoke): kept separate so a
  // transient revoke error surfaces a notice WITHOUT blanking the already-loaded list.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Monotonic request id: only the latest load() applies its result, so an out-of-order
  // focus-refetch (or a load still in flight at unmount) cannot overwrite fresher state.
  const latest = useRef(0);

  const load = useCallback(async () => {
    const id = ++latest.current;
    try {
      const res = await apiRequest<{ agents: Agent[] }>("/connected-agents", { method: "GET" });
      if (id !== latest.current) return;
      setAgents(res.agents);
      setLoadError(null);
      // A successful refresh is the canonical "state is fresh now" point: clear any
      // prior revoke-failure notice so it cannot outlive the data it referred to.
      setActionError(null);
    } catch {
      if (id !== latest.current) return;
      // Soft, fixed notice: never surface the raw "Request failed with status N" string.
      setLoadError("Could not load connected agents.");
    }
  }, []);

  useEffect(() => {
    void load();
    // Connect-confirmation: re-check when the window regains focus (the owner just
    // approved OAuth in another window/app). Cheap, no polling infrastructure.
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      // Invalidate any in-flight load so it cannot setState after teardown.
      latest.current++;
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  const revoke = async (clientId: string) => {
    setActionError(null);
    try {
      await apiRequest(`/connected-agents/${encodeURIComponent(clientId)}/revoke`, { method: "POST" });
      await load();
    } catch {
      // Fixed soft string, surfaced ABOVE the list so the list stays visible.
      setActionError("Could not revoke that agent, try again.");
    }
  };

  return (
    <section className="onb-card">
      <h2>Connected agents</h2>
      {actionError ? (
        <div className="pending" role="status" style={{ marginBottom: 12 }}>
          <span className="txt">{actionError}</span>
        </div>
      ) : null}
      {loadError ? (
        <div className="pending" role="status">
          <span className="txt">{loadError}</span>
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
