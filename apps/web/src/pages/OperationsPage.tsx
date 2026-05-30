import { PortButton, PortPill } from "./PillarPort";
import "./PillarPort.css";

const activeRuns = [
  ["Draft replies for cold leads", "Lead Response Worker", "Working"],
  ["Chase INV-211", "Receivables Worker", "Waiting"],
  ["Summarize my week", "Ops Brief Worker", "Queued"]
] as const;

const recentRuns = [
  ["Prepare scheduling windows", "Scheduling Worker", "Done"],
  ["Find missing project context", "Source Coverage Worker", "Blocked"]
] as const;

function runTone(status: string) {
  if (status === "Working" || status === "Done") return "success" as const;
  if (status === "Blocked") return "danger" as const;
  return "warning" as const;
}

function RunSection({ title, runs }: { title: string; runs: typeof activeRuns | typeof recentRuns }) {
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div className="port-section-label">{title}</div>
      <div style={{ display: "grid", gap: 6 }}>
        {runs.map((run) => (
          <div className="port-list-row" key={run[0]}>
            <span className="port-strong-cell">
              <strong>{run[0]}</strong>
              <small>{run[1]}</small>
            </span>
            <PortPill tone={runTone(run[2])}>{run[2]}</PortPill>
          </div>
        ))}
      </div>
    </div>
  );
}

export function OperationsPage() {
  return (
    <div className="tasks-landing-shell">
      <h1 className="visually-hidden">Tasks</h1>
      <aside className="tasks-rail">
        <RunSection runs={activeRuns} title="Working now" />
        <div aria-hidden className="tasks-rail__divider" />
        <RunSection runs={recentRuns} title="Delivered today" />
      </aside>

      <section className="tasks-center">
        <div style={{ display: "grid", gap: 14, flexShrink: 0 }}>
          <header>
            <span className="port-section-label">Task cockpit</span>
            <h2>Start a new task</h2>
            <p className="port-muted" style={{ maxWidth: 540, margin: 0 }}>
              Type a task in plain English. CoBrain routes it to the right lead and watches it deliver.
            </p>
          </header>

          <div className="tasks-chat-card">
            <textarea defaultValue="Find work that is blocked, explain why, and stage the next safe action." />
            <PortButton tone="primary">Stage task</PortButton>
          </div>
        </div>

        <div className="tasks-summary">
          <div style={{ display: "grid", gap: 16 }}>
            <RunSection runs={activeRuns} title="Working now" />
            <RunSection runs={recentRuns} title="Delivered today" />
          </div>
        </div>
      </section>

      <aside className="tasks-up-next">
        <span className="port-section-label" style={{ marginBottom: 6 }}>Up next</span>
        <span>Promotion suggestions and the activity feed land here next.</span>
      </aside>
    </div>
  );
}
