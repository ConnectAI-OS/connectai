import { Button, Card, Pill, StatusBadge } from "@cobrain/ui";
import {
  mockConnectionDetails,
  mockConnections,
  type MockPermissionRow
} from "@cobrain/fixtures";
import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Globe2,
  KeyRound,
  LockKeyhole,
  Plus,
  RefreshCw,
  ShieldCheck,
  Waypoints
} from "lucide-react";
import type { ConnectionHealth, ConnectionSummary } from "@cobrain/contracts";

const healthAccent: Record<ConnectionHealth, "forest" | "ochre" | "danger" | "info" | "neutral"> = {
  connected: "forest",
  needs_attention: "ochre",
  recommended_gap: "info",
  reconnecting: "info",
  unavailable: "neutral"
};

const permissionTone: Record<MockPermissionRow["state"], "forest" | "ochre" | "danger" | "info" | "neutral" | "outline"> = {
  approval_required: "ochre",
  available: "forest",
  blocked: "danger",
  planned: "outline"
};

const permissionIcon: Record<MockPermissionRow["state"], JSX.Element> = {
  approval_required: <LockKeyhole size={14} />,
  available: <CheckCircle2 size={14} />,
  blocked: <AlertTriangle size={14} />,
  planned: <CircleDashed size={14} />
};

const capabilityLabel: Record<ConnectionSummary["capabilities"][number], string> = {
  execute_after_approval: "Execute after approval",
  propose_action: "Draft proposals",
  read: "Read source"
};

function PermissionRows({ rows }: { rows: MockPermissionRow[] }) {
  return (
    <div className="permission-list permission-list--compact">
      {rows.map((row) => (
        <div className="permission-row" key={row.label}>
          <div>
            <strong>{row.label}</strong>
            <span>{row.note}</span>
          </div>
          <Pill tone={permissionTone[row.state]} icon={permissionIcon[row.state]}>
            {row.state.replace("_", " ")}
          </Pill>
        </div>
      ))}
    </div>
  );
}

export function ConnectionsPage() {
  const detailById = new Map(mockConnectionDetails.map((detail) => [detail.connectionId, detail]));
  const apiCount = mockConnections.filter((connection) => connection.mechanism === "api").length;
  const browserCount = mockConnections.filter((connection) => connection.mechanism === "browser").length;
  const needsAttentionCount = mockConnections.filter((connection) => connection.health === "needs_attention").length;
  const connectedCount = mockConnections.filter((connection) => connection.health === "connected").length;
  const recommendedCount = mockConnections.filter((connection) => connection.health === "recommended_gap").length;

  return (
    <section className="connections-page">
      <header className="connections-hero">
        <span className="cb-eyebrow">The more CoBrain can see, the more it can handle</span>
        <h1>Connections</h1>
        <p>
          Each tool you connect is more of your business CoBrain can notice and act on. You manage nothing after the first login:
          CoBrain keeps the connection alive and flags you only if it needs a hand.
        </p>
        <div className="connections-pills">
          <Pill tone="forest">{connectedCount} connected</Pill>
          <Pill tone="ochre">{needsAttentionCount} needs attention</Pill>
          <Pill tone="outline">{recommendedCount} recommended</Pill>
          <Pill tone="outline">{apiCount} API / {browserCount} browser</Pill>
        </div>
      </header>

      <div className="connection-grid connection-grid--owner">
        {mockConnections.map((connection) => {
          const detail = detailById.get(connection.id);
          const stat = connection.coverage?.sources[0]?.note ?? connection.nextStep ?? "Coverage not available yet.";

          return (
            <Card accent={healthAccent[connection.health]} className="connection-owner-card" key={connection.id}>
              <div className="connection-owner-card__header">
                <span className={`connection-owner-card__icon connection-owner-card__icon--${connection.provider}`}>
                  {connection.mechanism === "browser" ? <Globe2 size={18} /> : <Waypoints size={18} />}
                </span>
                <div>
                  <h2>{connection.label}</h2>
                  <small>{connection.lastSyncedAt ? `Synced ${new Date(connection.lastSyncedAt).toLocaleDateString()}` : "Available to connect"}</small>
                </div>
                <StatusBadge health={connection.health} />
              </div>

              <p>{detail?.description ?? connection.nextStep}</p>

              <div className="connection-capability-box">
                {connection.capabilities.map((capability) => (
                  <span key={capability}>
                    <strong>{capability === "read" ? "Reads" : capability === "propose_action" ? "Acts" : "Sends"}</strong>
                    {capabilityLabel[capability]}
                  </span>
                ))}
                <span>
                  <strong>Autonomy</strong>
                  {connection.capabilities.includes("execute_after_approval") ? "With approval" : "Read only"}
                </span>
              </div>

              {detail ? <PermissionRows rows={detail.permissionRows.slice(0, 2)} /> : null}

              {connection.health === "needs_attention" ? (
                <div className="connection-warning">
                  <AlertTriangle size={15} />
                  <span>Your login expired. Re-authorize so CoBrain can keep reading safely.</span>
                </div>
              ) : null}

              <div className="connection-owner-card__footer">
                <span>{stat}</span>
                <Button icon={connection.health === "connected" ? <RefreshCw size={15} /> : <Plus size={15} />} size="sm" variant={connection.health === "connected" ? "secondary" : "primary"}>
                  {connection.health === "connected" ? "Manage" : connection.health === "needs_attention" ? "Reconnect" : "Connect"}
                </Button>
              </div>
            </Card>
          );
        })}
      </div>

      <section className="connection-browser-hero">
        <div>
          <Pill tone="outline" icon={<Globe2 size={14} />}>
            Browser connector available
          </Pill>
          <h2>Connect a tool that has no integration</h2>
          <p>
            For the long tail of tools, CoBrain operates the website the way you would. You log in once in a secure
            window and clear your own 2FA. CoBrain never stores your password, just the session.
          </p>
          <div className="connection-browser-points">
            <span><CheckCircle2 size={15} /> No API required</span>
            <span><KeyRound size={15} /> One-time login</span>
            <span><ShieldCheck size={15} /> Every action logged</span>
          </div>
          <Button icon={<Plus size={15} />} variant="secondary">
            Add a tool by logging in
          </Button>
        </div>
        <aside>
          <span className="cb-eyebrow">Owners have connected</span>
          {["HoneyBook", "Dubsado", "The Knot", "Pic-Time"].map((tool) => (
            <div className="connection-owner-mini" key={tool}>
              <CircleDashed size={15} />
              <span>
                <strong>{tool}</strong>
                <small>Long-tail workspace tool</small>
              </span>
            </div>
          ))}
        </aside>
      </section>
    </section>
  );
}
