import {
  PillarShell,
  PortButton,
  PortCard,
  PortPill,
  StatRow
} from "./PillarPort";
import "./PillarPort.css";

const tabs = [
  { id: "availability", label: "Availability" },
  { id: "holds", label: "Protected holds" },
  { id: "cadence", label: "Cadence" },
  { id: "drafts", label: "Draft events" }
];

const blocks = [
  ["Mon · Jun 1", "9:00 AM", "Best review window", "45 min", "Best"],
  ["Mon · Jun 1", "2:00 PM", "Partner call candidate", "60 min", "Best"],
  ["Tue · Jun 2", "11:30 AM", "Short decision slot", "30 min", "Usable"],
  ["Thu · Jun 4", "10:00 AM", "Clean long block", "60 min", "Best"]
] as const;

export function CalendarPage() {
  return (
    <PillarShell activeTab="availability" pillar="Calendar" sub="Availability" tabs={tabs}>
      <StatRow
        stats={[
          { label: "Open this week", value: "15h" },
          { label: "Protected holds", value: 4 },
          { label: "Draft events", value: 2 },
          { label: "Needs approval", value: 1 }
        ]}
      />

      <div className="port-grid-two">
        <PortCard
          action={<PortButton>Regenerate options</PortButton>}
          padding="none"
          subtitle="Derived from safe calendar summaries"
          title="Availability blocks"
        >
          <table className="port-table">
            <thead>
              <tr>
                <th>Day</th>
                <th>Time</th>
                <th>Window</th>
                <th>Duration</th>
                <th>Fit</th>
              </tr>
            </thead>
            <tbody>
              {blocks.map((block) => (
                <tr key={`${block[0]}-${block[1]}`}>
                  <td>{block[0]}</td>
                  <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{block[1]}</td>
                  <td>{block[2]}</td>
                  <td>{block[3]}</td>
                  <td><PortPill tone={block[4] === "Best" ? "success" : "info"}>{block[4]}</PortPill></td>
                </tr>
              ))}
            </tbody>
          </table>
        </PortCard>

        <div className="port-stack">
          <PortCard title="Scheduling action draft" subtitle="Prepared locally until owner approval exists.">
            <div className="port-composer">
              <textarea defaultValue="Stage a 45 minute partner review next week. Prefer a clean morning or early afternoon window and keep the calendar write behind owner approval." />
              <div className="port-card__action">
                <PortButton>Hold dates</PortButton>
                <PortButton tone="primary">Approve calendar proposal</PortButton>
              </div>
            </div>
          </PortCard>
          <PortCard title="Source connections">
            <div className="port-list">
              {["Google Calendar", "Gmail context", "Granola"].map((source, index) => (
                <div className="port-list-row" key={source}>
                  <span className="port-strong-cell">
                    <strong>{source}</strong>
                    <small>{index === 2 ? "Recommended for meeting notes later" : "Synced 6 min ago"}</small>
                  </span>
                  <PortPill tone={index === 2 ? "neutral" : "success"}>{index === 2 ? "planned" : "connected"}</PortPill>
                </div>
              ))}
            </div>
          </PortCard>
        </div>
      </div>
    </PillarShell>
  );
}
