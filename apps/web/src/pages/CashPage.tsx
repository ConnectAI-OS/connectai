import {
  PillarShell,
  PortButton,
  PortCard,
  PortPill,
  StatRow
} from "./PillarPort";
import "./PillarPort.css";

const tabs = [
  { id: "payments", label: "Payments" },
  { id: "orders", label: "Orders" },
  { id: "revenue", label: "Revenue" },
  { id: "payouts", label: "Payouts" }
];

const orders = [
  ["INV-211", "dana@maplestone.example", "September wedding package", "Jun 5", "Unfulfilled", "$1,720"],
  ["INV-204", "mika@northstar.example", "Product launch retainer", "May 16", "Review", "$3,320"],
  ["ORD-889", "ana@luna.example", "Brand mini-session", "May 26", "Fulfilled", "$980"],
  ["INV-219", "greta@cedarhall.example", "Venue partner renewal", "Jun 11", "Blocked", "$2,450"]
] as const;

function orderTone(status: string) {
  if (status === "Fulfilled") return "success" as const;
  if (status === "Blocked" || status === "Review") return "warning" as const;
  return "neutral" as const;
}

export function CashPage() {
  return (
    <PillarShell activeTab="orders" pillar="Finance" sub="Orders" tabs={tabs}>
      <StatRow
        stats={[
          { label: "Total orders", value: "4" },
          { label: "Paid · 30d", value: "$3,820" },
          { label: "Avg. order", value: "$2,118" }
        ]}
      />

      <PortCard
        action={<PortButton>Export</PortButton>}
        padding="none"
        subtitle="Your storefront"
        title="All orders"
      >
        <table className="port-table">
          <thead>
            <tr>
              <th>Order</th>
              <th>Customer</th>
              <th>Product</th>
              <th>Date</th>
              <th>Status</th>
              <th style={{ textAlign: "right" }}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((order) => (
              <tr key={order[0]}>
                <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{order[0]}</td>
                <td>{order[1]}</td>
                <td style={{ color: "var(--fg-2)" }}>{order[2]}</td>
                <td style={{ color: "var(--fg-2)" }}>{order[3]}</td>
                <td><PortPill tone={orderTone(order[4])}>{order[4]}</PortPill></td>
                <td style={{ fontFamily: "var(--font-display)", fontWeight: 600, textAlign: "right" }}>{order[5]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </PortCard>
    </PillarShell>
  );
}
