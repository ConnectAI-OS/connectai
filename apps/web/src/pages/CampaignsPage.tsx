import {
  Archive,
  BarChart3,
  CircleHelp,
  Filter,
  Folder,
  MessageSquare,
  Pencil,
  Plus,
  Rocket,
  Trash2,
  Upload
} from "lucide-react";
import { PortButton, PortPill } from "./PillarPort";
import "./PillarPort.css";

const bundles = [
  ["fall", "Fall booking push", "Live"],
  ["mini", "Mini-session launch", "In Progress"],
  ["planner", "Planner partner outreach", "Draft"],
  ["studio", "Studio brand refresh", "Scheduled"]
] as const;

const creatives = [
  ["Golden-hour lead carousel", "Instagram Carousel", "2h ago", "3.8K", "$0"],
  ["Mini-session static offer", "Meta Static", "5h ago", "12.1K", "$218"],
  ["Referral reel script", "Instagram Reel", "1d ago", "—", "$0"]
] as const;

export function CampaignsPage() {
  return (
    <div className="content-shell">
      <h1 className="visually-hidden">Campaigns</h1>
      <nav aria-label="Content lane" className="content-lane-nav">
        <a className="is-active" href="/campaigns">Ads</a>
        <a href="/campaigns">Socials</a>
        <a href="/campaigns">Outreach</a>
      </nav>

      <div className="content-workspace">
        <aside className="content-sidebar">
          <div className="content-sidebar__top">
            <div className="content-sidebar__brand">
              <span className="content-sidebar__logo"><Rocket size={18} /></span>
              <span>
                <span className="content-sidebar__title">Ads Manager</span>
                <span className="content-sidebar__tagline">Active Bundles</span>
              </span>
            </div>
            <button className="content-sidebar__button" type="button">
              <Plus size={14} />
              New Campaign
            </button>
          </div>

          <div className="content-sidebar__scroll">
            <div className="content-sidebar__section">Campaign bundles</div>
            <div style={{ display: "grid", gap: 2, marginBottom: 16 }}>
              {bundles.map((bundle, index) => (
                <a className={`content-bundle-link ${index === 0 ? "is-active" : ""}`} href="/campaigns" key={bundle[0]}>
                  <strong>{bundle[1]}</strong>
                  <small>{bundle[2]}</small>
                </a>
              ))}
            </div>

            <div style={{ display: "grid", gap: 2 }}>
              <a className="content-nav-link" href="/campaigns"><Rocket size={16} />Campaigns</a>
              <a className="content-nav-link" href="/campaigns"><Folder size={16} />Asset Library</a>
              <a className="content-nav-link" href="/campaigns"><BarChart3 size={16} />Analytics</a>
              <a className="content-nav-link" href="/campaigns"><Archive size={16} />Archive</a>
            </div>
          </div>

          <div className="content-sidebar__footer">
            <span className="content-footer-link"><CircleHelp size={16} />Help</span>
            <span className="content-footer-link"><MessageSquare size={16} />Feedback</span>
          </div>
        </aside>

        <main className="content-main">
          <section className="content-detail">
            <header className="content-detail__head">
              <div className="content-breadcrumb">
                Campaigns
                <span aria-hidden>›</span>
                Fall booking push
              </div>
              <div className="content-detail__row">
                <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                  <h2>Fall booking push</h2>
                  <PortPill tone="success">Live</PortPill>
                </div>
                <div className="content-ghost-actions">
                  <button className="content-ghost-button" type="button"><Filter size={14} />Filter</button>
                  <button className="content-ghost-button" type="button"><Plus size={14} />Add Creative</button>
                  <button className="content-ghost-button" type="button"><Trash2 size={14} />Delete</button>
                </div>
              </div>
            </header>

            <div className="content-creative-grid">
              {creatives.map((creative) => (
                <article className="content-creative-card" key={creative[0]}>
                  <div className="content-creative-media">
                    <span className="content-media-chip">{creative[1]}</span>
                  </div>
                  <div className="content-creative-body">
                    <strong>{creative[0]}</strong>
                    <small>Last edited {creative[2]}</small>
                    <div className="content-creative-footer">
                      <div className="content-mini-stats">
                        <span>Impr <b>{creative[3]}</b></span>
                        <span>Spend <b>{creative[4]}</b></span>
                      </div>
                      <button aria-label="Edit creative" className="content-ghost-button" type="button">
                        <Pencil size={16} />
                      </button>
                    </div>
                  </div>
                </article>
              ))}
              <button className="content-new-creative" type="button">
                <Upload size={20} />
                <strong>New Creative</strong>
                <small>Upload video or image</small>
              </button>
            </div>

            <div className="content-metrics">
              <span className="port-strong-cell">
                <small>Budget Utilized</small>
                <strong>$218.00</strong>
                <small style={{ color: "var(--success-600)" }}>$1,782.00 remaining</small>
              </span>
              <span className="port-strong-cell">
                <small>Creatives</small>
                <strong>3</strong>
              </span>
            </div>
          </section>
        </main>

        <aside className="content-chat-rail">
          <div className="content-chat-rail__tabs">
            <button className="is-active" type="button">Chat</button>
            <button type="button">CoBrain</button>
            <button type="button">Actions</button>
          </div>
          <div className="content-chat-rail__body">
            <div className="content-chat-card">
              <strong>Campaign brief</strong>
              <p>Generate three ad variations for September mini sessions, using approved brand voice and recent lead questions.</p>
            </div>
            <div className="content-chat-card">
              <strong>CoBrain</strong>
              <p>I can refresh the lead carousel, stage one static offer, and keep spend paused until you approve.</p>
            </div>
            <div className="content-chat-card">
              <strong>Suggested action</strong>
              <p>Move the Bryant Park image higher in the carousel. Confidence 84%.</p>
            </div>
          </div>
          <div className="content-chat-actions">
            <PortButton tone="primary">Apply proposal</PortButton>
            <PortButton>Ask CoBrain</PortButton>
          </div>
        </aside>
      </div>
    </div>
  );
}
