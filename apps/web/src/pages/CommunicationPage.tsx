import {
  PillarShell,
  PortButton,
  PortCard,
  PortPill,
  StatRow
} from "./PillarPort";
import "./PillarPort.css";

const tabs = [
  { id: "leads", label: "Leads" },
  { id: "deals", label: "Deals" },
  { id: "sequences", label: "Sequences" },
  { id: "inbox", label: "Inbox" },
  { id: "accounts", label: "Accounts" }
];

type LeadRow = readonly [string, string, string, string, string, string];

const leads: LeadRow[] = [
  ["Maya Chen", "maya.chen@northstar.example", "Northstar Robotics", "Qualified", "Today · 4:24 PM", "2 unread"],
  ["Theo Marquez", "theo@atlas-clinic.example", "Atlas Clinic Group", "Proposal", "Today · 11:42 AM", "Approved"],
  ["Lena Ortiz", "lena@foundry-foods.example", "Foundry Foods", "Contacted", "Yesterday · 3:10 PM", "1 unread"],
  ["Priya Shah", "priya@cabinlabs.example", "Cabin Labs", "New", "May 27", "Needs approval"],
  ["Jordan Ellis", "jordan@meridian-school.example", "Meridian Private School", "Closed · Won", "May 24", "Handoff"]
] as const;

function stageTone(stage: string) {
  if (stage.includes("Won") || stage === "Qualified") return "success" as const;
  if (stage === "Proposal") return "warning" as const;
  if (stage === "Contacted") return "info" as const;
  return "neutral" as const;
}

export function CommunicationPage() {
  return (
    <PillarShell activeTab="leads" pillar="Sales" sub="Leads" tabs={tabs}>
      <StatRow
        stats={[
          { label: "Open leads", value: 4 },
          { label: "Qualified leads", value: 1 },
          { label: "Won deals", value: 1 },
          { label: "Total contacts", value: 5 }
        ]}
      />

      <PortCard
        action={
          <>
            <select aria-label="Filter leads" className="port-button">
              <option>Last correspondence</option>
              <option>Unread</option>
              <option>All leads</option>
              <option>Qualified</option>
            </select>
            <input aria-label="Search contacts" className="port-button" placeholder="Search name, email, company" />
            <PortButton tone="primary">+ Add lead</PortButton>
            <PortButton>Import leads</PortButton>
            <PortButton>Load Instagram messages</PortButton>
          </>
        }
        padding="none"
        subtitle="All contacts in this workspace"
        title="Leads"
      >
        <table className="port-table">
          <thead>
            <tr>
              <th>Lead</th>
              <th>Company</th>
              <th>Stage</th>
              <th>Last correspondence</th>
            </tr>
          </thead>
          <tbody>
            {leads.map((lead, index) => (
              <tr
                key={lead[0]}
                style={{
                  background: index === 0 ? "rgba(61, 91, 74, 0.055)" : "transparent",
                  boxShadow: index === 0 ? "inset 3px 0 0 var(--forest-600)" : "none"
                }}
                tabIndex={0}
              >
                <td>
                  <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 999,
                        background: index === 0 || index === 2 ? "var(--forest-600)" : "transparent",
                        boxShadow: index === 0 || index === 2 ? "0 0 0 3px rgba(61, 91, 74, 0.12)" : "none",
                        flex: "0 0 auto"
                      }}
                    />
                    <span className="port-strong-cell">
                      <strong>{lead[0]}</strong>
                      <small>{lead[1]}</small>
                    </span>
                  </span>
                </td>
                <td style={{ color: "var(--fg-2)" }}>{lead[2]}</td>
                <td><PortPill tone={stageTone(lead[3])}>{lead[3]}</PortPill></td>
                <td>
                  <span className="port-strong-cell">
                    <span style={{ color: "var(--fg-2)", fontSize: 13 }}>{lead[4]}</span>
                    <small>{lead[5]}</small>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </PortCard>
    </PillarShell>
  );
}
