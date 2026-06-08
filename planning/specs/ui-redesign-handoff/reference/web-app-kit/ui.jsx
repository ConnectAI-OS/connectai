/* ConnectAI web app — sample data + core components */
const { useState } = React;

/* ---------------- sample data ---------------- */
const SEED_INSIGHTS = [
  {
    id: "i1", pillar: "sales", pillarLabel: "Sales", conf: "high", confLabel: "High confidence",
    ts: "noticed 2 min ago", day: "Today",
    obs: "A Sequoia partner asked about the data room twice and hasn't heard back in 2 days.",
    src: "Gmail · Dana @ Sequoia",
    draft: "Hi Dana — sorry for the lag, end of quarter here. The data room link is below with refreshed metrics. Happy to walk through the numbers Thursday if useful.",
    why: "Stalled investor diligence threads slow the round; your standard turnaround is same-day during a raise.",
    action: "Approve & send",
  },
  {
    id: "i2", pillar: "ops", pillarLabel: "Operations", conf: "high", confLabel: "High confidence",
    ts: "noticed 18 min ago", day: "Today",
    obs: "Your 1:1 with Maya moved twice this week and isn't on the calendar for Friday.",
    src: "Calendar · recurring 1:1",
    draft: "Create a 30-min hold Friday 2:00pm — \"Maya 1:1\" — and send her a quick note offering to move it if the time's bad.",
    why: "Recurring 1:1s that fall off the calendar tend to lapse for weeks.",
    action: "Approve & schedule",
  },
  {
    id: "i3", pillar: "marketing", pillarLabel: "Marketing", conf: "review", confLabel: "Review carefully",
    ts: "noticed 1 hr ago", day: "Today",
    obs: "Three leads from last week's launch went cold — no reply after the first touch.",
    src: "Gmail · 3 threads",
    draft: "Send each a short, friendly re-engagement note in your voice, referencing what they asked about and offering a Tuesday slot per your scheduling rule.",
    why: "Low confidence: two of the three are warm intros, where tone matters — worth a glance before sending.",
    action: "Review 3 drafts",
  },
];

const PROFFERED = {
  id: "p1", pillar: "finance", pillarLabel: "Finance",
  ts: "this morning", obs: "Reply rate on outbound dropped to 31% this week, down from 48%. Two large invoices (Acme, Northwind) cross 30 days overdue on Thursday.",
  src: "Gmail · Finance",
};

const BRAIN = {
  voice: [
    { txt: "Opens warm and direct — \"Hi [first name] —\" with an em-dash, never \"Dear\".", meta: "learned from 22 approved sends" },
    { txt: "Apologizes briefly for delays, never over-explains. Keeps it to one clause.", meta: "learned from your edits, 2 days ago" },
    { txt: "Signs off \"Talk soon,\" for warm threads, \"Best,\" for new contacts.", meta: "learned from 14 approved sends" },
  ],
  policies: [
    { txt: "Never offer more than a 20% annual discount without my sign-off.", meta: "added by you · Apr 3" },
    { txt: "Standard customer turnaround we promise is two business days.", meta: "added by you · Apr 3" },
    { txt: "Investor updates go out the first Monday of the month.", meta: "inferred · approved Apr 28" },
  ],
  entities: [
    { txt: "Acme Corp — enterprise pilot, decision by end of Q2. Champion: Dana Reyes.", meta: "12 threads · last touch 3 days ago" },
    { txt: "Sequoia (Dana) — lead investor in the round, fast email cadence.", meta: "8 threads · diligence in progress" },
  ],
  playbooks: [
    { txt: "When an investor thread goes quiet for 5 days mid-raise, send a light nudge with one fresh metric.", meta: "learned from 4 outcomes" },
  ],
};

const CONNECTIONS = [
  { id: "gmail", name: "Gmail", icon: "mail", sub: "synced 4 min ago · 1,204 threads", status: "ok", statusLabel: "Connected" },
  { id: "cal", name: "Google Calendar", icon: "calendar", sub: "synced 4 min ago", status: "ok", statusLabel: "Connected" },
  { id: "slack", name: "Slack", icon: "slack", sub: "session expired — log in to reconnect", status: "warn", statusLabel: "Action required", cta: "Reconnect" },
  { id: "granola", name: "Granola", icon: "mic", sub: "meeting transcripts", status: "ok", statusLabel: "Connected" },
  { id: "drive", name: "Google Drive", icon: "file", sub: "suggested — the loop hit a gap on deal docs", status: "idle", statusLabel: "Not connected", cta: "Connect" },
];

window.CoData = { SEED_INSIGHTS, PROFFERED, BRAIN, CONNECTIONS };

/* ---------------- Sidebar ---------------- */
function Sidebar({ view, setView, counts, theme, toggleTheme }) {
  const items = [
    { id: "feed", label: "Take-action feed", icon: "inbox", ct: counts.feed },
    { id: "brain", label: "Brain", icon: "brain" },
    { id: "connections", label: "Connections", icon: "plug", ct: counts.conn },
  ];
  return (
    <aside className="sidebar">
      <div className="side-brand">
        <img src="../../assets/cobrain-mark.svg" alt="" />
        <span className="wm">Co<b>Brain</b></span>
      </div>
      <div className="side-section">Workspace</div>
      {items.map(it => (
        <button key={it.id} className={"nav-item" + (view === it.id ? " active" : "")} onClick={() => setView(it.id)}>
          <Icon name={it.icon} size={17} stroke={1.9} />
          <span>{it.label}</span>
          {it.ct ? <span className="ct">{it.ct}</span> : null}
        </button>
      ))}
      <div className="side-spacer"></div>
      <div className="side-foot">
        <div className="avatar">JD</div>
        <div className="who">Jordan Diaz<small>Northwind Studio</small></div>
        <button className="theme-toggle" onClick={toggleTheme} title="Toggle theme">
          <Icon name={theme === "dark" ? "sun" : "moon"} size={15} />
        </button>
      </div>
    </aside>
  );
}
window.Sidebar = Sidebar;

/* ---------------- Insight card ---------------- */
function InsightCard({ data, onResolve }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.draft);
  const [edited, setEdited] = useState(false);
  const [state, setState] = useState("open"); // open | sent | rejected

  function approve() {
    setState("sent");
    setTimeout(() => onResolve && onResolve(data.id, edited ? "edited" : "approved"), 1400);
  }
  function reject() {
    setState("rejected");
    setTimeout(() => onResolve && onResolve(data.id, "rejected"), 700);
  }

  if (state === "sent") {
    return (
      <div className="insight">
        <div className="sent-state">
          <div className="check"><Icon name="check" size={17} /></div>
          <div className="txt">{data.action.includes("schedule") ? "Scheduled" : "Sent"} — recorded in the action ledger.
            <small>{edited ? "Your edit was captured. ConnectAI proposed a brain update." : "Approved as drafted."}</small>
          </div>
        </div>
      </div>
    );
  }
  if (state === "rejected") {
    return <div className="insight gone"></div>;
  }

  return (
    <div className="insight">
      <div className="ins-head">
        <div className="ins-meta">
          <span className={"pillar " + data.pillar}>{data.pillarLabel}</span>
          <span className={"conf " + data.conf}><span className="dot"></span>{data.confLabel}</span>
        </div>
        <span className="ins-ts">{data.ts}</span>
      </div>
      <div className="ins-body">
        <div className="obs">
          <div className="k">Noticed</div>
          <p>{data.obs}</p>
          <span className="src"><Icon name="arrow" size={12} stroke={2} />{data.src}</span>
        </div>
        <div className="draft">
          <div className="k">I'd {data.action.toLowerCase().includes("schedule") ? "do this" : "send this"} — in your voice</div>
          <div
            className={"editable" + (editing ? " editing" : "")}
            contentEditable={editing}
            suppressContentEditableWarning={true}
            onInput={e => { setDraft(e.currentTarget.textContent); setEdited(true); }}
          >{data.draft}</div>
        </div>
      </div>
      <div className="ins-foot">
        {edited
          ? <span className="saved"><Icon name="check" size={13} />edit captured — teaches your brain</span>
          : <span className="why">Why: {data.why}</span>}
        <button className="btn btn-ghost" onClick={reject}>Reject</button>
        <button className="btn btn-secondary" onClick={() => setEditing(e => !e)}>
          <Icon name="edit" size={14} />{editing ? "Done" : "Edit"}
        </button>
        <button className="btn btn-primary" onClick={approve}>{data.action}</button>
      </div>
    </div>
  );
}
window.InsightCard = InsightCard;
