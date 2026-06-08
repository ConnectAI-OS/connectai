/* ConnectAI web app — shell + state */
const { useState: useState_, useEffect } = React;

function App() {
  const [onboarded, setOnboarded] = useState_(false);
  const [view, setView] = useState_("feed");
  const [theme, setTheme] = useState_("light");
  const { SEED_INSIGHTS } = window.CoData;
  const [insights, setInsights] = useState_(SEED_INSIGHTS);

  useEffect(() => { document.documentElement.setAttribute("data-theme", theme); }, [theme]);
  function toggleTheme() { setTheme(t => (t === "light" ? "dark" : "light")); }

  function resolve(id) {
    setTimeout(() => setInsights(list => list.filter(i => i.id !== id)), 50);
  }

  if (!onboarded) {
    return <Onboarding onDone={() => setOnboarded(true)} />;
  }

  const titles = {
    feed: { h: "Take-action feed", s: "what i noticed · what i'd do" },
    brain: { h: "Brain", s: "knowledge bank · query" },
    connections: { h: "Connections", s: "tool health" },
  };
  const counts = { feed: insights.length || null, conn: 1 };

  return (
    <div className="app">
      <Sidebar view={view} setView={setView} counts={counts} theme={theme} toggleTheme={toggleTheme} />
      <div className="main">
        <header className="topbar">
          <div>
            <h1>{titles[view].h}</h1>
            <div className="sub">{titles[view].s}</div>
          </div>
          <div className="right">
            <span className="sensing"><span className="pulse"></span>sensing · 41 threads scanned</span>
          </div>
        </header>
        <div className="scroll">
          {view === "feed" && <div className="page"><FeedScreen insights={insights} onResolve={resolve} /></div>}
          {view === "brain" && <BrainScreen />}
          {view === "connections" && <ConnectionsScreen />}
        </div>
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
