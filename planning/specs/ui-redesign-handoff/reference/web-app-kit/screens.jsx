/* ConnectAI web app — screens */
const { useState: useS, useRef } = React;

/* ---------------- Take-action feed ---------------- */
function FeedScreen({ insights, onResolve }) {
  const { PROFFERED } = window.CoData;
  if (insights.length === 0) {
    return (
      <div className="empty">
        <img className="mark" src="../../assets/cobrain-mark.svg" alt="" />
        <h3>All clear.</h3>
        <p>ConnectAI is watching your tools and will surface anything that needs you.</p>
      </div>
    );
  }
  return (
    <div className="feed">
      <div className="feed-day">Today</div>

      {/* read-only proffered insight */}
      <div className="insight">
        <div className="ins-head">
          <div className="ins-meta">
            <span className={"pillar " + PROFFERED.pillar}>{PROFFERED.pillarLabel}</span>
            <span className="conf review"><span className="dot"></span>Proffered insight</span>
          </div>
          <span className="ins-ts">{PROFFERED.ts}</span>
        </div>
        <div style={{ padding: "16px 18px" }}>
          <div className="k" style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: ".1em", textTransform: "uppercase", color: "var(--fg-subtle)", marginBottom: 8 }}>Worth knowing</div>
          <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: "var(--fg)" }}>{PROFFERED.obs}</p>
          <span className="src" style={{ marginTop: 12, display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, color: "var(--slate)", borderBottom: "1px solid var(--slate-wash)", cursor: "pointer" }}>
            <Icon name="arrow" size={12} stroke={2} />{PROFFERED.src}
          </span>
        </div>
      </div>

      {insights.map(i => <InsightCard key={i.id} data={i} onResolve={onResolve} />)}
    </div>
  );
}
window.FeedScreen = FeedScreen;

/* ---------------- Brain (Knowledge bank + Query) ---------------- */
const ANSWERS = {
  default: {
    text: "You committed to ship the billing rework by May 15 and to send Acme a revised SOW. Pricing stays flat through Q2, and Dana at Sequoia gets the refreshed data room this week.",
    cites: ["Gmail · Acme thread", "Calendar · Apr 9 review", "Granola · notes"],
  },
};

function QuerySection() {
  const [q, setQ] = useS("");
  const [asked, setAsked] = useS(false);
  const [loading, setLoading] = useS(false);
  const suggestions = [
    "What did we agree at the April review?",
    "What changed this week?",
    "What is our refund policy?",
    "What do we know about Acme's concerns?",
  ];
  function ask(text) {
    const query = text || q;
    if (!query.trim()) return;
    setQ(query); setAsked(true); setLoading(true);
    setTimeout(() => setLoading(false), 1100);
  }
  return (
    <div>
      <div className="ask-hero">
        <div className="eyebrow">Query &amp; reflection</div>
        <h2>Ask your company <em>anything.</em></h2>
      </div>
      <div className="ask-bar">
        <input
          value={q} onChange={e => setQ(e.target.value)}
          onKeyDown={e => e.key === "Enter" && ask()}
          placeholder="What changed this week?" autoFocus
        />
        <button className="go" onClick={() => ask()} aria-label="Ask"><Icon name="arrow" size={18} stroke={2.2} /></button>
      </div>
      {!asked && (
        <div className="suggest">
          {suggestions.map(s => <button key={s} className="chip" onClick={() => ask(s)}>{s}</button>)}
        </div>
      )}
      {asked && (
        <div className="answer">
          <div className="a-meta">
            <span className="fresh"><span className="dot"></span>grounded</span>
            <span>as of today · 6 sources · last 90 days</span>
          </div>
          {loading
            ? <span className="typing"><i></i><i></i><i></i></span>
            : <React.Fragment>
                <p>{ANSWERS.default.text}</p>
                <div className="cites">
                  {ANSWERS.default.cites.map(c => <span className="cite" key={c}><Icon name="file" size={11} stroke={1.8} />{c}</span>)}
                </div>
              </React.Fragment>}
        </div>
      )}
    </div>
  );
}
window.QuerySection = QuerySection;

function KnowledgeBank() {
  const { BRAIN } = window.CoData;
  const cats = [
    { key: "voice", title: "Voice", desc: "How you write", icon: "spark", color: "var(--accent)", wash: "var(--accent-wash)", items: BRAIN.voice },
    { key: "policies", title: "Policies", desc: "The rules your business runs by", icon: "shield", color: "var(--slate)", wash: "var(--slate-wash)", items: BRAIN.policies },
    { key: "entities", title: "Entities", desc: "People, customers, accounts", icon: "user", color: "var(--clay)", wash: "var(--clay-wash)", items: BRAIN.entities },
    { key: "playbooks", title: "Playbooks", desc: "Repeatable plays ConnectAI learned", icon: "brain", color: "#a8780f", wash: "var(--gold-wash)", items: BRAIN.playbooks },
  ];
  return (
    <div>
      <div style={{ marginBottom: 18 }}>
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>Everything ConnectAI has learned about your business — owner-approved, versioned, and one-tap revertible. Not a black box.</p>
      </div>

      <div className="pending">
        <Icon name="spark" size={18} style={{ color: "#a8780f", flex: "none" }} />
        <div className="txt"><b>Pending:</b> from your edit 2 days ago, ConnectAI wants to learn — "keeps apologies to one clause." Approve to add it to your voice.</div>
        <button className="btn btn-secondary" style={{ flex: "none" }}>Review</button>
      </div>

      <div className="brain-grid">
        {cats.map(c => (
          <div className="brain-cat" key={c.key}>
            <div className="bc-head">
              <div className="ic" style={{ background: c.wash, color: c.color }}><Icon name={c.icon} size={17} stroke={1.9} /></div>
              <div><h3>{c.title}</h3><p>{c.desc}</p></div>
              <span className="n">{c.items.length}</span>
            </div>
            <div className="bc-body">
              {c.items.map((it, k) => (
                <div className="brain-item" key={k}>
                  <div className="txt">{it.txt}<small>{it.meta}</small></div>
                  <button className="revert"><Icon name="undo" size={11} style={{ marginRight: 4, verticalAlign: "-1px" }} />revert</button>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
window.KnowledgeBank = KnowledgeBank;

function BrainScreen() {
  const [section, setSection] = useS("knowledge");
  const sections = [
    { id: "knowledge", label: "Knowledge bank", icon: "brain" },
    { id: "query", label: "Query", icon: "spark" },
  ];
  return (
    <div className="page wide">
      <div style={{ marginBottom: 18 }}>
        <div className="eyebrow">The durable asset</div>
        <h2 style={{ fontFamily: "var(--font-serif)", fontWeight: 500, fontSize: 30, letterSpacing: "-.02em", color: "var(--fg-strong)", margin: "8px 0 16px" }}>The brain</h2>
        <div className="seg">
          {sections.map(s => (
            <button key={s.id} className={"seg-btn" + (section === s.id ? " active" : "")} onClick={() => setSection(s.id)}>
              <Icon name={s.icon} size={15} stroke={1.9} />{s.label}
            </button>
          ))}
        </div>
      </div>
      {section === "knowledge" ? <KnowledgeBank /> : <QuerySection />}
    </div>
  );
}
window.BrainScreen = BrainScreen;

/* ---------------- Connections ---------------- */
function ConnectionsScreen() {
  const { CONNECTIONS } = window.CoData;
  return (
    <div className="page">
      <div style={{ marginBottom: 20 }}>
        <div className="eyebrow">Connection management</div>
        <h2 style={{ fontFamily: "var(--font-serif)", fontWeight: 500, fontSize: 30, letterSpacing: "-.02em", color: "var(--fg-strong)", margin: "8px 0 4px" }}>Your connected tools</h2>
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>Connecting is how the brain learns. One action resolves every problem.</p>
      </div>
      <div className="conn-list">
        {CONNECTIONS.map(c => (
          <div className="conn" key={c.id}>
            <div className="ic"><Icon name={c.icon} size={18} stroke={1.8} /></div>
            <div><div className="nm">{c.name}</div><div className="sub">{c.sub}</div></div>
            <span className={"st " + c.status}><span className="dot"></span>{c.statusLabel}</span>
            {c.cta && <button className="btn btn-secondary" style={{ marginLeft: 12 }}>{c.cta}</button>}
          </div>
        ))}
      </div>
    </div>
  );
}
window.ConnectionsScreen = ConnectionsScreen;

/* ---------------- Onboarding ---------------- */
function Onboarding({ onDone }) {
  const [gmail, setGmail] = useS(false);
  const [cal, setCal] = useS(false);
  const [seeding, setSeeding] = useS(false);
  const connectedCount = (gmail ? 1 : 0) + (cal ? 1 : 0);

  function connect(which) {
    if (which === "gmail") setGmail(true);
    if (which === "cal") setCal(true);
    setSeeding(true);
    setTimeout(() => setSeeding(false), 1600);
  }
  return (
    <div className="onb">
      <div className="onb-card">
        <div className="onb-brand">
          <img src="../../assets/cobrain-mark.svg" alt="" />
          <span className="wm">Co<b>Brain</b></span>
        </div>
        <h1>Connect the tools you already <em>use.</em></h1>
        <p className="lead">ConnectAI learns your business and starts surfacing what needs doing. You approve everything — nothing sends without your tap.</p>

        <div className={"tool-row" + (gmail ? " connected" : "")}>
          <div className="ic" style={{ color: gmail ? "var(--accent)" : "var(--fg-muted)" }}><Icon name="mail" size={18} stroke={1.8} /></div>
          <div><div className="nm">Gmail</div><div className="sub">{gmail ? "Connected · reading your last 90 days" : "One-click sign-in"}</div></div>
          <div className="act">
            {gmail
              ? <span className="st ok" style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, textTransform: "uppercase", letterSpacing: ".04em", color: "var(--ok)", display: "flex", alignItems: "center", gap: 6 }}><Icon name="check" size={14} />Connected</span>
              : <button className="btn btn-primary" onClick={() => connect("gmail")}>Connect</button>}
          </div>
        </div>

        <div className={"tool-row" + (cal ? " connected" : "")}>
          <div className="ic" style={{ color: cal ? "var(--accent)" : "var(--fg-muted)" }}><Icon name="calendar" size={18} stroke={1.8} /></div>
          <div><div className="nm">Google Calendar</div><div className="sub">{cal ? "Connected" : "One-click sign-in"}</div></div>
          <div className="act">
            {cal
              ? <span className="st ok" style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, textTransform: "uppercase", letterSpacing: ".04em", color: "var(--ok)", display: "flex", alignItems: "center", gap: 6 }}><Icon name="check" size={14} />Connected</span>
              : <button className="btn btn-secondary" onClick={() => connect("cal")}>Connect</button>}
          </div>
        </div>

        <div className="tool-row">
          <div className="ic"><Icon name="plug" size={18} stroke={1.8} /></div>
          <div><div className="nm">Add another tool</div><div className="sub">Log in once — we capture the session, no password stored</div></div>
          <div className="act"><button className="btn btn-ghost">Browse</button></div>
        </div>

        {seeding && (
          <div className="seeding">
            <div className="spin"></div>
            <div className="txt">Deriving your company brain<small>Reading recent history to learn your voice and customers…</small></div>
          </div>
        )}

        <div className="onb-foot">
          <button className="skip" onClick={onDone}>Skip for now</button>
          <button className="btn btn-primary btn-lg" disabled={connectedCount === 0} style={{ opacity: connectedCount === 0 ? 0.45 : 1 }} onClick={onDone}>
            Enter ConnectAI <Icon name="arrow" size={16} stroke={2.2} />
          </button>
        </div>
      </div>
    </div>
  );
}
window.Onboarding = Onboarding;
