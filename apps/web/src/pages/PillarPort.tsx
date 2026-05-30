import type { ReactNode } from "react";

export type PillTone = "neutral" | "success" | "warning" | "danger" | "info";

export interface PillarTab {
  id: string;
  label: string;
}

export function PillarShell({
  activeTab,
  children,
  pillar,
  sub,
  tabs
}: {
  activeTab: string;
  children: ReactNode;
  pillar: string;
  sub: string;
  tabs: PillarTab[];
}) {
  return (
    <section className="pillar-shell">
      <header className="pillar-header">
        <div>
          <div className="pillar-header__eyebrow">{pillar} · {sub}</div>
          <h1>{sub}</h1>
        </div>
      </header>
      <nav className="pillar-subnav" aria-label={`${pillar} sections`}>
        {tabs.map((tab) => (
          <button
            aria-current={tab.id === activeTab ? "page" : undefined}
            className={tab.id === activeTab ? "is-active" : ""}
            key={tab.id}
            type="button"
          >
            {tab.label}
          </button>
        ))}
      </nav>
      <div className="pillar-content">{children}</div>
    </section>
  );
}

export function PortCard({
  action,
  children,
  className = "",
  padding,
  subtitle,
  title
}: {
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
  padding?: string;
  subtitle?: ReactNode;
  title?: ReactNode;
}) {
  return (
    <section className={`port-card ${className}`}>
      {title ? (
        <header className="port-card__header">
          <div>
            <h2>{title}</h2>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          {action ? <div className="port-card__action">{action}</div> : null}
        </header>
      ) : null}
      {children ? (
        <div className={padding === "none" ? "port-card__body port-card__body--flush" : "port-card__body"}>
          {children}
        </div>
      ) : null}
    </section>
  );
}

export function PortButton({
  children,
  tone = "secondary"
}: {
  children: ReactNode;
  tone?: "primary" | "secondary" | "ghost";
}) {
  return (
    <button className={`port-button port-button--${tone}`} type="button">
      {children}
    </button>
  );
}

export function PortPill({ children, tone = "neutral" }: { children: ReactNode; tone?: PillTone }) {
  return <span className={`port-pill port-pill--${tone}`}>{children}</span>;
}

export function StatRow({ stats }: { stats: Array<{ delta?: string; label: string; positive?: boolean; value: string | number }> }) {
  return (
    <div className="port-stat-grid" style={{ gridTemplateColumns: `repeat(${stats.length}, minmax(0, 1fr))` }}>
      {stats.map((stat) => (
        <PortCard className="port-stat-card" key={stat.label}>
          <div className="port-stat-card__label">{stat.label}</div>
          <strong>{stat.value}</strong>
          {stat.delta ? <span className={stat.positive === false ? "is-negative" : ""}>{stat.positive === false ? "↓" : "↑"} {stat.delta}</span> : null}
        </PortCard>
      ))}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="port-empty">{children}</div>;
}
