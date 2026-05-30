import { Button, Card, Pill, RoutePlaceholder, StatusBadge } from "@cobrain/ui";
import {
  mockConnectionDetails,
  mockConnections,
  mockLiveWorkItems,
  mockWorkspaceSummary,
  type MockPermissionRow
} from "@cobrain/fixtures";
import {
  CalendarClock,
  CheckCircle2,
  Clock3,
  DatabaseZap,
  LockKeyhole,
  Mail,
  PanelTopOpen,
  PlugZap,
  ShieldCheck,
  Sparkles
} from "lucide-react";

const coreConnectionIds = ["conn_gmail", "conn_calendar"];

const permissionTone: Record<MockPermissionRow["state"], "forest" | "ochre" | "danger" | "info" | "neutral" | "outline"> = {
  approval_required: "ochre",
  available: "forest",
  blocked: "danger",
  planned: "outline"
};

function PermissionRows({ rows }: { rows: MockPermissionRow[] }) {
  return (
    <div className="permission-list">
      {rows.map((row) => (
        <div className="permission-row" key={row.label}>
          <div>
            <strong>{row.label}</strong>
            <span>{row.note}</span>
          </div>
          <Pill tone={permissionTone[row.state]}>{row.state.replace("_", " ")}</Pill>
        </div>
      ))}
    </div>
  );
}

export function ConnectPage() {
  const coreConnections = mockConnections.filter((connection) => coreConnectionIds.includes(connection.id));
  const laterConnections = mockConnections.filter((connection) => !coreConnectionIds.includes(connection.id));
  const detailById = new Map(mockConnectionDetails.map((detail) => [detail.connectionId, detail]));
  const browserUseDetail = detailById.get("conn_browser");

  return (
    <RoutePlaceholder
      description="Connect the first sources, watch the recent window become usable, and see exactly what CoBrain will not store or execute."
      eyebrow="Setup"
      title="Connect sources"
    >
      <div className="page-stack">
        <Card accent="forest" className="onboarding-panel">
          <div className="card-heading">
            <Pill tone="forest" icon={<Sparkles size={14} />}>
              Core setup path
            </Pill>
            <StatusBadge status="pending" />
          </div>
          <div className="setup-steps" aria-label="Founder setup progress">
            <div className="setup-step is-complete">
              <span className="setup-step__icon">
                <Mail size={17} />
              </span>
              <div>
                <strong>Gmail connected</strong>
                <small>Recent derived thread summaries are available.</small>
              </div>
            </div>
            <div className="setup-step is-complete">
              <span className="setup-step__icon">
                <CalendarClock size={17} />
              </span>
              <div>
                <strong>Google Calendar connected</strong>
                <small>Availability summaries are ready for grounded answers.</small>
              </div>
            </div>
            <div className="setup-step is-current">
              <span className="setup-step__icon">
                <DatabaseZap size={17} />
              </span>
              <div>
                <strong>First brain seed running</strong>
                <small>{mockWorkspaceSummary.brainSeed.fullHistoryBackfill.note}</small>
              </div>
            </div>
          </div>
          <div
            aria-label="Full history backfill progress"
            aria-valuemax={100}
            aria-valuemin={0}
            aria-valuenow={mockWorkspaceSummary.brainSeed.fullHistoryBackfill.percent}
            className="progress progress--labeled"
            role="progressbar"
          >
            <span style={{ width: `${mockWorkspaceSummary.brainSeed.fullHistoryBackfill.percent}%` }} />
          </div>
          <div className="progress-label">
            <span>Recent window usable</span>
            <strong>{mockWorkspaceSummary.brainSeed.fullHistoryBackfill.percent}% backfill</strong>
          </div>
        </Card>

        <Card accent="info">
          <div className="card-heading">
            <h2>Privacy posture</h2>
            <Pill tone="info" icon={<ShieldCheck size={14} />}>
              Derived durable
            </Pill>
          </div>
          <dl className="privacy-grid">
            <div>
              <dt>Durable</dt>
              <dd>Derived facts, summaries, safe breadcrumbs, connection health, and ledger metadata.</dd>
            </div>
            <div>
              <dt>Ephemeral</dt>
              <dd>Raw email and calendar content during ingest, then dropped after synthesis.</dd>
            </div>
            <div>
              <dt>Not executable</dt>
              <dd>Email sends and calendar writes remain proposals until owner approval exists server-side.</dd>
            </div>
          </dl>
        </Card>
      </div>

      <div className="page-stack">
        {coreConnections.map((connection) => {
          const detail = detailById.get(connection.id);
          return (
            <Card accent={connection.health === "connected" ? "forest" : "ochre"} key={connection.id}>
              <div className="card-heading">
                <h2>{connection.label}</h2>
                <StatusBadge health={connection.health} />
              </div>
              <p>{connection.nextStep}</p>
              {detail ? <PermissionRows rows={detail.permissionRows} /> : null}
              <Button disabled icon={<LockKeyhole size={15} />}>
                OAuth backend planned
              </Button>
            </Card>
          );
        })}

        <Card accent="ochre">
          <div className="card-heading">
            <h2>Later sources</h2>
            <Pill tone="ochre" icon={<PlugZap size={14} />}>
              Recommended or unavailable
            </Pill>
          </div>
          <div className="list">
            {laterConnections.map((connection) => (
              <div className="list-row" key={connection.id}>
                <span>
                  <strong>{connection.label}</strong>
                  <small>{connection.nextStep}</small>
                </span>
                <StatusBadge health={connection.health} />
              </div>
            ))}
          </div>
        </Card>

        <Card accent="neutral">
          <div className="card-heading">
            <h2>Browser-use login</h2>
            <Pill tone="outline" icon={<PanelTopOpen size={14} />}>
              Planned
            </Pill>
          </div>
          <p>{browserUseDetail?.description}</p>
          {browserUseDetail ? <PermissionRows rows={browserUseDetail.permissionRows} /> : null}
          <div className="browser-use-states">
            <Pill tone="neutral" icon={<Clock3 size={14} />}>
              Session capture unavailable
            </Pill>
            <Pill tone="outline" icon={<CheckCircle2 size={14} />}>
              Drift checks planned
            </Pill>
          </div>
        </Card>

        <Card accent="info">
          <div className="card-heading">
            <h2>Live seed work</h2>
            <Pill tone="info" icon={<DatabaseZap size={14} />}>
              Mock-backed
            </Pill>
          </div>
          <div className="list">
            {mockLiveWorkItems.map((item) => (
              <div className="list-row" key={item.id}>
                <span>
                  <strong>{item.title}</strong>
                  <small>{item.etaLabel}</small>
                </span>
                <Pill tone={item.state === "working" ? "forest" : "outline"}>{item.state}</Pill>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </RoutePlaceholder>
  );
}
