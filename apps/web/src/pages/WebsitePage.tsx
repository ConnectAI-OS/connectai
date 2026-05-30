import { PortButton, PortCard, PortPill } from "./PillarPort";
import "./PillarPort.css";

const pages = [
  ["Home", "/", "edited"],
  ["Services", "/services", "review"],
  ["About", "/about", "stable"],
  ["Contact", "/contact", "edited"]
] as const;

const proposals = [
  ["Refresh homepage hero offer", "ready", "91% confidence"],
  ["Move Bryant Park image higher", "needs review", "84% confidence"],
  ["Add mini-session interest field", "queued", "78% confidence"]
] as const;

export function WebsitePage() {
  return (
    <section className="port-editor-shell" aria-label="CoBrain website update workspace">
      <header className="port-editor-topbar">
        <strong style={{ fontFamily: "var(--font-display)", fontSize: 18 }}>CoBrain Website</strong>
        <span className="port-pill">cobrain.site</span>
        <div className="port-card__action">
          <span className="port-muted">Saved 2 min ago</span>
          <PortButton tone="primary">Publish</PortButton>
        </div>
      </header>

      <div className="port-editor-main">
        <aside className="port-editor-rail">
          <div className="pillar-subnav" style={{ padding: "0 10px" }}>
            {["Pages", "Blocks", "Layers"].map((tab, index) => (
              <button className={index === 0 ? "is-active" : ""} key={tab} type="button">{tab}</button>
            ))}
          </div>
          <div className="port-card__body">
            <div className="port-section-label" style={{ marginBottom: 12 }}>Site pages</div>
            <div className="port-list">
              {pages.map((page) => (
                <div className="port-list-row" key={page[0]}>
                  <span className="port-strong-cell">
                    <strong>{page[0]}</strong>
                    <small>{page[1]}</small>
                  </span>
                  <PortPill tone={page[2] === "stable" ? "info" : page[2] === "review" ? "warning" : "success"}>
                    {page[2]}
                  </PortPill>
                </div>
              ))}
            </div>
          </div>
        </aside>

        <main className="port-editor-canvas">
          <div className="port-site-preview">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "18px 28px", borderBottom: "1px solid var(--border)" }}>
              <strong style={{ fontFamily: "var(--font-display)", fontSize: 18 }}>CoBrain Studio</strong>
              <PortButton tone="primary">Inquire</PortButton>
            </div>
            <section className="port-site-preview__hero">
              <PortPill tone="success">CoBrain proposed edit</PortPill>
              <h1>Golden-hour mini sessions, planned around your real calendar.</h1>
              <p style={{ maxWidth: 410, color: "var(--fg-2)", lineHeight: 1.55 }}>
                CoBrain drafted a sharper homepage offer using the active campaign, recent lead questions, and owner-approved warm voice rules.
              </p>
              <PortButton tone="primary">Ask about September mini sessions</PortButton>
            </section>
            <section style={{ padding: "44px 56px" }}>
              <div className="port-section-label">Recent client note</div>
              <h2 style={{ maxWidth: 420, fontFamily: "var(--font-display)", fontSize: 30, lineHeight: 1.1 }}>
                "The session felt calm, direct, and easy. We knew exactly what to expect before we arrived."
              </h2>
            </section>
          </div>
        </main>

        <aside className="port-editor-side">
          <div className="pillar-subnav" style={{ padding: "0 10px" }}>
            {["Proposals", "CoBrain", "Actions"].map((tab, index) => (
              <button className={index === 0 ? "is-active" : ""} key={tab} type="button">{tab}</button>
            ))}
          </div>
          <div className="port-card__body port-stack">
            <PortPill tone="success">Ready for review</PortPill>
            <h2 style={{ margin: 0, fontFamily: "var(--font-display)", fontSize: 24 }}>Refresh homepage hero offer</h2>
            <p className="port-muted">The new CTA matches the active offer and keeps owner approval before publish.</p>
            {proposals.map((proposal) => (
              <PortCard key={proposal[0]}>
                <span className="port-strong-cell">
                  <strong>{proposal[0]}</strong>
                  <small>{proposal[2]}</small>
                </span>
                <div style={{ marginTop: 10 }}>
                  <PortPill tone={proposal[1] === "ready" ? "success" : proposal[1] === "queued" ? "info" : "warning"}>
                    {proposal[1]}
                  </PortPill>
                </div>
              </PortCard>
            ))}
            <div className="port-card__action" style={{ justifyContent: "flex-start" }}>
              <PortButton tone="primary">Apply proposal</PortButton>
              <PortButton>Ask CoBrain</PortButton>
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}
