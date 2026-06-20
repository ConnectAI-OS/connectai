import type { AgentDemoValues, Tool } from "./useAgentDemo";
import { TAB_ICONS } from "./useAgentDemo";

// Helper: blink caret element
function Caret({ style }: { style: React.CSSProperties }) {
  return (
    <span
      className="mkt-caret"
      style={{
        display: "inline-block",
        verticalAlign: "text-bottom",
        marginLeft: 1,
        animation: "blink 1s step-end infinite",
        ...style,
      }}
    />
  );
}

// Helper: spinner element
function Spinner({ style }: { style: React.CSSProperties }) {
  return (
    <span
      className="mkt-spinner"
      style={{
        display: "inline-block",
        borderRadius: "50%",
        animation: "spin 0.7s linear infinite",
        ...style,
      }}
    />
  );
}

interface TabBarProps {
  isCursor: boolean;
  isClaude: boolean;
  isCodex: boolean;
  setTool: (t: Tool) => void;
}

function tabStyle(active: boolean): React.CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    fontFamily: "var(--font-sans)",
    fontSize: 12.5,
    fontWeight: active ? 600 : 500,
    cursor: "pointer",
    padding: "5px 2px 6px",
    background: "transparent",
    border: "none",
    borderBottom: `2px solid ${active ? "var(--accent)" : "transparent"}`,
    color: active ? "var(--accent)" : "var(--fg-muted)",
    transition: "all 160ms var(--ease)",
  };
}

function TabBar({ isCursor, isClaude, isCodex, setTool }: TabBarProps) {
  return (
    <div style={{ position: "relative", zIndex: 2, display: "flex", justifyContent: "center", margin: "30px 0 18px" }}>
      <div style={{ display: "flex", gap: 20 }}>
        <button onClick={() => setTool("cursor")} style={tabStyle(isCursor)}>
          <span
            style={{
              width: 14,
              height: 14,
              flexShrink: 0,
              background: `url('${TAB_ICONS.cursor}') center/contain no-repeat`,
            }}
          />
          Cursor
        </button>
        <button onClick={() => setTool("claude")} style={tabStyle(isClaude)}>
          <span
            style={{
              width: 14,
              height: 14,
              flexShrink: 0,
              background: `url('${TAB_ICONS.claude}') center/contain no-repeat`,
            }}
          />
          Claude
        </button>
        <button onClick={() => setTool("codex")} style={tabStyle(isCodex)}>
          <span
            style={{
              width: 14,
              height: 14,
              flexShrink: 0,
              background: `url('${TAB_ICONS.codex}') center/contain no-repeat`,
            }}
          />
          Codex
        </button>
      </div>
    </div>
  );
}

// ============ CURSOR (VS Code dark IDE) ============
function CursorWindow({ v }: { v: AgentDemoValues }) {
  return (
    <div
      data-theme="dark"
      style={{
        display: "flex",
        flexDirection: "column",
        height: 560,
        background: "#1e1e1e",
        border: "1px solid rgba(23,32,27,0.22)",
        borderRadius: 12,
        overflow: "hidden",
        boxShadow: "0 24px 60px rgba(23,32,27,0.22)",
        fontFamily: "var(--font-sans)",
      }}
    >
      {/* Title bar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "10px 14px",
          background: "#181818",
          borderBottom: "1px solid #2d2d2d",
        }}
      >
        <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#e0625e" }} />
        <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#e0b658" }} />
        <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#5bbf7a" }} />
        <span style={{ marginLeft: 14, fontSize: 12, color: "#9a9a9a", whiteSpace: "nowrap" }}>
          deal-review.md &mdash; acme-corp
        </span>
        <span style={{ marginLeft: "auto", fontSize: 11, color: "#6f6f6f", whiteSpace: "nowrap" }}>Cursor</span>
      </div>
      {/* Body */}
      <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
        {/* Activity bar */}
        <div
          style={{
            width: 46,
            flexShrink: 0,
            background: "#181818",
            borderRight: "1px solid #2d2d2d",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 22,
            padding: "14px 0",
            color: "#7d7d7d",
          }}
        >
          <span style={{ position: "relative", color: "#e8e8e8" }}>
            <span
              style={{
                position: "absolute",
                left: -14,
                top: -3,
                bottom: -3,
                width: 2,
                background: "#e8e8e8",
              }}
            />
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" style={{ width: 20, height: 20 }}>
              <path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
              <path d="M13 2v7h7" />
            </svg>
          </span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" style={{ width: 20, height: 20 }}>
            <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
          </svg>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" style={{ width: 20, height: 20 }}>
            <circle cx="6" cy="6" r="2.4" /><circle cx="6" cy="18" r="2.4" /><circle cx="18" cy="9" r="2.4" />
            <path d="M18 11.4c0 4-6 2-6 6.6M6 8.4v7.2" />
          </svg>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" style={{ width: 20, height: 20 }}>
            <polygon points="7 4 20 12 7 20 7 4" />
          </svg>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" style={{ width: 20, height: 20 }}>
            <rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" />
            <rect x="3" y="14" width="7" height="7" rx="1" /><path d="M17.5 14v7M14 17.5h7" />
          </svg>
        </div>
        {/* Explorer sidebar */}
        <div
          style={{
            width: 206,
            flexShrink: 0,
            background: "#1e1e1e",
            borderRight: "1px solid #2d2d2d",
            padding: "12px 0",
            fontSize: 12,
            whiteSpace: "nowrap",
            overflow: "hidden",
          }}
        >
          <div style={{ fontSize: 10.5, letterSpacing: "0.1em", color: "#858585", padding: "0 14px 10px" }}>EXPLORER</div>
          <div style={{ display: "flex", alignItems: "center", gap: 5, color: "#cfcfcf", fontWeight: 700, fontSize: 10.5, letterSpacing: "0.03em", padding: "2px 12px 5px" }}>
            <span style={{ fontSize: 9 }}>&#9662;</span>ACME-CORP
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#e8e8e8", background: "#2a2d2e", borderLeft: "2px solid #0e639c", padding: "3px 14px 3px 18px" }}>
            <span style={{ color: "#519aba", fontSize: 10, fontWeight: 700 }}>MD</span>deal-review.md
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#bcbcbc", padding: "3px 14px 3px 18px" }}>
            <span style={{ color: "#6f9bd8", fontSize: 10, fontWeight: 700 }}>MD</span>renewal-notes.md
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#bcbcbc", padding: "3px 14px 3px 18px" }}>
            <span style={{ color: "#6f9bd8", fontSize: 10, fontWeight: 700 }}>MD</span>README.md
          </div>
          <div style={{ fontSize: 10.5, letterSpacing: "0.1em", color: "#858585", padding: "16px 14px 8px" }}>MCP TOOLS</div>
          <div style={{ display: "flex", alignItems: "center", gap: 7, color: "#bcbcbc", padding: "3px 14px" }}>
            <span style={{ width: 7, height: 7, borderRadius: "50%", background: "#73c991" }} />
            connectai <span style={{ color: "#6f6f6f" }}>&middot; query</span>
          </div>
        </div>
        {/* Chat panel */}
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", background: "#1e1e1e" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "11px 14px", borderBottom: "1px solid #2d2d2d" }}>
            <span style={{ fontSize: 11.5, fontWeight: 700, letterSpacing: "0.07em", color: "#e6e6e6" }}>CHAT</span>
            <span style={{ fontSize: 11.5, color: "#7a7a7a" }}>Agent</span>
            <span
              style={{
                marginLeft: "auto",
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontFamily: "var(--font-mono)",
                fontSize: 10,
                color: "#73c991",
                border: "1px solid rgba(115,201,145,0.3)",
                borderRadius: 999,
                padding: "3px 8px",
              }}
            >
              <span style={{ width: 5, height: 5, borderRadius: "50%", background: "#73c991" }} />
              connectai mcp
            </span>
          </div>
          {/* Messages */}
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
              justifyContent: "flex-end",
              gap: 12,
              padding: 16,
              overflow: "hidden",
            }}
          >
            {v.showUser && (
              <div
                className="mkt-rise"
                style={{
                  background: "#2a2a2a",
                  border: "1px solid #383838",
                  borderRadius: 8,
                  padding: "10px 12px",
                  animation: "rise 300ms var(--ease) both",
                }}
              >
                <div style={{ fontSize: 10.5, color: "#8a8a8a", marginBottom: 4 }}>You</div>
                <div style={{ fontSize: 13.5, lineHeight: 1.5, color: "#e0e0e0" }}>{v.fullQuery}</div>
              </div>
            )}
            {v.showTool && (
              <div className="mkt-rise" style={{ animation: "rise 300ms var(--ease) both" }}>
                <div
                  style={{
                    border: "1px solid #333",
                    borderRadius: 8,
                    background: "#252526",
                    padding: "9px 11px",
                    marginBottom: 11,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={{ color: "#7a7a7a", fontSize: 11, transform: "rotate(90deg)" }}>&#9656;</span>
                    <svg viewBox="0 0 24 24" fill="none" stroke="#4ec9b0" strokeWidth="1.9" strokeLinecap="round" style={{ width: 14, height: 14 }}>
                      <path d="M9 2v6M15 2v6M7 8h10v3a5 5 0 0 1-10 0z M12 16v6" />
                    </svg>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "#d4d4d4" }}>connectai_query</span>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 9.5, color: "#7a7a7a", border: "1px solid #3a3a3a", borderRadius: 4, padding: "1px 5px" }}>MCP</span>
                    {v.searching && (
                      <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 7, fontFamily: "var(--font-mono)", fontSize: 11, color: "#8a8a8a" }}>
                        <Spinner style={{ width: 11, height: 11, border: "1.6px solid #3a3a3a", borderTopColor: "#4ec9b0" }} />
                        running
                      </span>
                    )}
                    {v.showSources && (
                      <span style={{ marginLeft: "auto", fontFamily: "var(--font-mono)", fontSize: 11, color: "#73c991" }}>
                        &#10003; 5 sources &middot; 1.4s
                      </span>
                    )}
                  </div>
                  {v.showSources && (
                    <div
                      className="mkt-fade"
                      style={{
                        marginTop: 9,
                        display: "flex",
                        flexDirection: "column",
                        gap: 4,
                        fontFamily: "var(--font-mono)",
                        fontSize: 11,
                        color: "#9a9a9a",
                        animation: "fade 240ms both",
                      }}
                    >
                      <div style={{ color: "#7a7a7a" }}>&nbsp;&nbsp;query: &ldquo;Acme Corp deal status&rdquo;</div>
                      <div><span style={{ color: "#6f6f6f" }}>&nbsp;&nbsp;&#8627;</span> <span style={{ color: "#c98ad6" }}>slack:#deals</span> &middot; Dan, yesterday</div>
                      <div><span style={{ color: "#6f6f6f" }}>&nbsp;&nbsp;&#8627;</span> <span style={{ color: "#d69a6f" }}>granola:&ldquo;Acme Robotics QBR&rdquo;</span></div>
                      <div><span style={{ color: "#6f6f6f" }}>&nbsp;&nbsp;&#8627;</span> <span style={{ color: "#e8915a" }}>hubspot:deal</span> &middot; contract-sent</div>
                      <div><span style={{ color: "#6f6f6f" }}>&nbsp;&nbsp;&#8627;</span> <span style={{ color: "#8a91f0" }}>linear:SSO-142</span> &middot; cleared &nbsp; <span style={{ color: "#8c7bff" }}>stripe:invoice</span> &middot; pending</div>
                    </div>
                  )}
                </div>
                {v.showAnswer && (
                  <p style={{ fontSize: 13.5, lineHeight: 1.62, color: "#d4d4d4", margin: "0 0 12px" }}>
                    {v.answerText}
                    {v.answerStreaming && (
                      <Caret style={{ width: 7, height: 15, background: "#d4d4d4", marginLeft: 2 }} />
                    )}
                  </p>
                )}
                {v.showActions && (
                  <div className="mkt-rise" style={{ animation: "rise 280ms var(--ease) both" }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 9,
                        fontFamily: "var(--font-mono)",
                        fontSize: 11.5,
                        color: "#bcbcbc",
                        border: "1px solid #333",
                        borderRadius: 7,
                        background: "#252526",
                        padding: "9px 11px",
                      }}
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="#4ec9b0" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 14, height: 14, flexShrink: 0 }}>
                        <path d="m12 2 9 5-9 5-9-5 9-5z" /><path d="m3 12 9 5 9-5" /><path d="m3 17 9 5 9-5" />
                      </svg>
                      <span style={{ color: "#d4d4d4" }}>Synthesized 5 sources &rarr; 1 record</span>
                      <span style={{ marginLeft: "auto", color: "#6f6f6f" }}>as of 2m ago</span>
                    </div>
                    {v.a2Done && (
                      <div
                        className="mkt-fade"
                        style={{
                          fontSize: 11,
                          lineHeight: 1.5,
                          color: "#6f6f6f",
                          padding: "9px 2px 0",
                          animation: "fade 280ms both",
                        }}
                      >
                        Shared with every agent on your MCP. ConnectAI reads your tools — it never writes to them.
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
          {/* Composer */}
          <div style={{ padding: "12px 14px" }}>
            <div style={{ background: "#262626", border: "1px solid #3a3a3a", borderRadius: 9, padding: "10px 11px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 7, minHeight: 20 }}>
                <span style={{ color: "#6f6f6f", fontSize: 13, fontFamily: "var(--font-mono)" }}>@</span>
                <span style={{ flex: 1, minWidth: 0, fontSize: 13.5, color: "#e0e0e0", whiteSpace: "nowrap", overflow: "hidden" }}>
                  {v.composerText}
                  {v.showCaret && <Caret style={{ width: 2, height: 15, background: "#4daafc" }} />}
                  {v.composerEmpty && <span style={{ color: "#6f6f6f" }}>Plan, search, build anything</span>}
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10 }}>
                <span style={{ fontSize: 11, color: "#9a9a9a", border: "1px solid #3a3a3a", borderRadius: 6, padding: "3px 9px" }}>Agent &#9662;</span>
                <span style={{ fontSize: 11, color: "#9a9a9a", border: "1px solid #3a3a3a", borderRadius: 6, padding: "3px 9px" }}>claude-4-sonnet &#9662;</span>
                <span
                  style={{
                    marginLeft: "auto",
                    width: 26,
                    height: 26,
                    borderRadius: 6,
                    background: "#0e639c",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: "#fff",
                  }}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" style={{ width: 14, height: 14 }}>
                    <path d="M12 19V5M5 12l7-7 7 7" />
                  </svg>
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ============ CLAUDE DESKTOP (light app) ============
function ClaudeWindow({ v }: { v: AgentDemoValues }) {
  return (
    <div
      data-theme="light"
      style={{
        display: "flex",
        flexDirection: "column",
        height: 560,
        background: "#faf9f5",
        border: "1px solid rgba(23,32,27,0.14)",
        borderRadius: 12,
        overflow: "hidden",
        boxShadow: "0 24px 60px rgba(23,32,27,0.16)",
        fontFamily: "var(--font-sans)",
        color: "#23211c",
      }}
    >
      {/* Title bar */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "11px 14px", background: "#f0eee6", borderBottom: "1px solid #e4e1d6" }}>
        <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#e0625e" }} />
        <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#e0b658" }} />
        <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#5bbf7a" }} />
        <span style={{ marginLeft: "auto", marginRight: "auto", fontSize: 12, color: "#8a8578", transform: "translateX(-20px)" }}>Claude</span>
      </div>
      {/* Body */}
      <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
        {/* Sidebar */}
        <div
          style={{
            width: 212,
            flexShrink: 0,
            background: "#f0eee6",
            borderRight: "1px solid #e4e1d6",
            display: "flex",
            flexDirection: "column",
            padding: "14px 12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 9, padding: "2px 6px 16px" }}>
            <svg viewBox="0 0 24 24" style={{ width: 18, height: 18 }}>
              <g stroke="#d97757" strokeWidth="2.3" strokeLinecap="round">
                <path d="M12 3v18" /><path d="M3 12h18" /><path d="M5.5 5.5l13 13" /><path d="M18.5 5.5l-13 13" />
              </g>
            </svg>
            <span style={{ fontSize: 15, fontWeight: 600, color: "#23211c" }}>Claude</span>
          </div>
          <button
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              fontSize: 13,
              color: "#3d3a32",
              background: "#fffdf8",
              border: "1px solid #e4e1d6",
              borderRadius: 9,
              padding: "9px 12px",
              cursor: "pointer",
              textAlign: "left",
            }}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15 }}>
              <path d="M12 5v14M5 12h14" />
            </svg>
            New chat
          </button>
          <div style={{ fontSize: 11, color: "#8a8578", margin: "18px 6px 8px", letterSpacing: "0.02em" }}>Recents</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
            <div style={{ fontSize: 13, color: "#23211c", background: "#e5e1d5", borderRadius: 7, padding: "8px 10px" }}>Acme Q3 renewal</div>
            <div style={{ fontSize: 13, color: "#5c574c", padding: "8px 10px" }}>Weekly priorities</div>
            <div style={{ fontSize: 13, color: "#5c574c", padding: "8px 10px" }}>Nimbus security review</div>
          </div>
          <div
            style={{
              marginTop: "auto",
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "9px 10px",
              borderRadius: 8,
              background: "#e9e5d9",
            }}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="#7a7567" strokeWidth="1.8" strokeLinecap="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
              <path d="M9 2v6M15 2v6M7 8h10v3a5 5 0 0 1-10 0z M12 16v6" />
            </svg>
            <span style={{ fontSize: 12, color: "#5c574c" }}>connectai</span>
            <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 5, fontSize: 10.5, color: "#3f8a5e" }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#3f8a5e" }} />
              connected
            </span>
          </div>
        </div>
        {/* Main */}
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "11px 20px", borderBottom: "1px solid #ede9df" }}>
            <span style={{ fontSize: 13.5, fontWeight: 600, color: "#3d3a32" }}>Claude Sonnet 4.5 &#9662;</span>
            <span
              style={{
                marginLeft: "auto",
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontFamily: "var(--font-mono)",
                fontSize: 10,
                color: "#b5663f",
                border: "1px solid rgba(217,119,87,0.34)",
                borderRadius: 999,
                padding: "3px 9px",
              }}
            >
              <span style={{ width: 5, height: 5, borderRadius: "50%", background: "#d97757" }} />
              connectai connector
            </span>
          </div>
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
              justifyContent: "flex-end",
              gap: 16,
              padding: "20px 28px",
              overflow: "hidden",
            }}
          >
            {v.showUser && (
              <div
                className="mkt-rise"
                style={{
                  alignSelf: "flex-end",
                  maxWidth: "80%",
                  background: "#f0eee6",
                  borderRadius: 14,
                  padding: "12px 16px",
                  fontSize: 14.5,
                  lineHeight: 1.5,
                  color: "#23211c",
                  animation: "rise 300ms var(--ease) both",
                }}
              >
                {v.fullQuery}
              </div>
            )}
            {v.showTool && (
              <div className="mkt-rise" style={{ display: "flex", gap: 13, alignItems: "flex-start", animation: "rise 300ms var(--ease) both" }}>
                <svg viewBox="0 0 24 24" style={{ width: 21, height: 21, flexShrink: 0, marginTop: 2 }}>
                  <g stroke="#d97757" strokeWidth="2.2" strokeLinecap="round">
                    <path d="M12 3v18" /><path d="M3 12h18" /><path d="M5.5 5.5l13 13" /><path d="M18.5 5.5l-13 13" />
                  </g>
                </svg>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ border: "1px solid #e4e1d6", borderRadius: 11, background: "#fffdf8", padding: "11px 13px", marginBottom: 13 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                      <svg viewBox="0 0 24 24" fill="none" stroke="#8a8578" strokeWidth="1.9" strokeLinecap="round" style={{ width: 14, height: 14 }}>
                        <path d="M9 2v6M15 2v6M7 8h10v3a5 5 0 0 1-10 0z M12 16v6" />
                      </svg>
                      <span style={{ fontSize: 13, color: "#3d3a32" }}>Used <strong>connectai</strong></span>
                      <span style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: "#8a8578" }}>query</span>
                      {v.searching && (
                        <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 7, fontSize: 11.5, color: "#8a8578" }}>
                          <Spinner style={{ width: 11, height: 11, border: "1.6px solid #ddd8c9", borderTopColor: "#d97757" }} />
                          running
                        </span>
                      )}
                      {v.showSources && (
                        <span style={{ marginLeft: "auto", fontSize: 11.5, color: "#5c574c" }}>5 sources &middot; 1.4s</span>
                      )}
                    </div>
                    {v.showSources && (
                      <div
                        className="mkt-fade"
                        style={{
                          marginTop: 10,
                          display: "flex",
                          flexDirection: "column",
                          gap: 6,
                          fontSize: 12,
                          color: "#5c574c",
                          animation: "fade 240ms both",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span style={{ width: 7, height: 7, borderRadius: 2, background: "#7c3a8c" }} />
                          <span style={{ fontFamily: "var(--font-mono)" }}>slack &middot; #deals</span> &mdash; Dan, yesterday
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span style={{ width: 7, height: 7, borderRadius: 2, background: "#e8643c" }} />
                          <span style={{ fontFamily: "var(--font-mono)" }}>granola &middot; &ldquo;Acme Robotics QBR&rdquo;</span>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span style={{ width: 7, height: 7, borderRadius: 2, background: "#e8915a" }} />
                          <span style={{ fontFamily: "var(--font-mono)" }}>hubspot &middot; deal</span> &mdash; contract-sent
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <span style={{ width: 7, height: 7, borderRadius: 2, background: "#6f5bd0" }} />
                          <span style={{ fontFamily: "var(--font-mono)" }}>linear &middot; SSO-142</span> &mdash; cleared &nbsp;&middot;&nbsp;{" "}
                          <span style={{ fontFamily: "var(--font-mono)" }}>stripe &middot; invoice</span> &mdash; pending
                        </div>
                      </div>
                    )}
                  </div>
                  {v.showAnswer && (
                    <p style={{ fontSize: 14.5, lineHeight: 1.66, color: "#26241f", margin: "0 0 14px" }}>
                      {v.answerText}
                      {v.answerStreaming && (
                        <Caret style={{ width: 8, height: 16, background: "#d97757", marginLeft: 2 }} />
                      )}
                    </p>
                  )}
                  {v.showActions && (
                    <div className="mkt-rise" style={{ animation: "rise 280ms var(--ease) both" }}>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 11,
                          border: "1px solid #e4e1d6",
                          borderRadius: 11,
                          background: "#fffdf8",
                          padding: "11px 13px",
                        }}
                      >
                        <span
                          style={{
                            width: 30,
                            height: 30,
                            flexShrink: 0,
                            borderRadius: 8,
                            background: "var(--accent-wash)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            color: "var(--accent)",
                          }}
                        >
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 17, height: 17 }}>
                            <path d="m12 2 9 5-9 5-9-5 9-5z" /><path d="m3 12 9 5 9-5" /><path d="m3 17 9 5 9-5" />
                          </svg>
                        </span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 13, fontWeight: 600, color: "#3d3a32" }}>Synthesized into one record &middot; Acme Robotics</div>
                          <div style={{ fontSize: 12, color: "#8a8578", marginTop: 1 }}>5 sources &middot; HubSpot, Slack, Granola, Linear, Stripe</div>
                        </div>
                        <span style={{ fontSize: 11, color: "#a39d8e" }}>as of 2m</span>
                      </div>
                      {v.a2Done && (
                        <div
                          className="mkt-fade"
                          style={{
                            fontSize: 12,
                            lineHeight: 1.5,
                            color: "#8a8578",
                            padding: "10px 2px 0",
                            animation: "fade 280ms both",
                          }}
                        >
                          Shared with every agent on your MCP. ConnectAI reads your tools — it never writes to them.
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
          {/* Composer */}
          <div style={{ padding: "14px 28px 18px" }}>
            <div
              style={{
                background: "#fffdf8",
                border: "1px solid #e4e1d6",
                borderRadius: 14,
                boxShadow: "0 4px 16px rgba(23,32,27,0.06)",
                padding: "13px 15px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", minHeight: 22 }}>
                <span style={{ flex: 1, minWidth: 0, fontSize: 14, color: "#26241f", whiteSpace: "nowrap", overflow: "hidden" }}>
                  {v.composerText}
                  {v.showCaret && <Caret style={{ width: 2, height: 16, background: "#d97757" }} />}
                  {v.composerEmpty && <span style={{ color: "#a39d8e" }}>Reply to Claude&hellip;</span>}
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 11 }}>
                <span
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 7,
                    border: "1px solid #e4e1d6",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: "#8a8578",
                  }}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" style={{ width: 14, height: 14 }}>
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </span>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    fontSize: 12,
                    color: "#8a8578",
                    border: "1px solid #e4e1d6",
                    borderRadius: 7,
                    padding: "4px 9px",
                  }}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" style={{ width: 13, height: 13 }}>
                    <path d="M9 2v6M15 2v6M7 8h10v3a5 5 0 0 1-10 0z M12 16v6" />
                  </svg>
                  Tools &middot; 1
                </span>
                <span style={{ marginLeft: "auto", fontSize: 12.5, color: "#8a8578" }}>Claude Sonnet 4.5</span>
                <span
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: "50%",
                    background: "#d97757",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: "#fff",
                  }}
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15 }}>
                    <path d="M12 19V5M5 12l7-7 7 7" />
                  </svg>
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ============ CODEX (CLI / TUI dark terminal) ============
function CodexWindow({ v }: { v: AgentDemoValues }) {
  return (
    <div
      data-theme="dark"
      style={{
        display: "flex",
        flexDirection: "column",
        height: 560,
        background: "#0d0d0d",
        border: "1px solid rgba(23,32,27,0.22)",
        borderRadius: 12,
        overflow: "hidden",
        boxShadow: "0 24px 60px rgba(23,32,27,0.22)",
      }}
    >
      {/* Title bar */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "11px 14px", background: "#070707", borderBottom: "1px solid #232323" }}>
        <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#e0625e" }} />
        <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#e0b658" }} />
        <span style={{ width: 11, height: 11, borderRadius: "50%", background: "#5bbf7a" }} />
        <span style={{ marginLeft: 12, fontFamily: "var(--font-mono)", fontSize: 11.5, color: "#6f6f6f", whiteSpace: "nowrap" }}>
          codex &mdash; ~/acme-corp
        </span>
        <span style={{ marginLeft: "auto", fontFamily: "var(--font-mono)", fontSize: 11, color: "#4a4a4a" }}>zsh</span>
      </div>
      {/* Terminal body */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          justifyContent: "flex-end",
          gap: 2,
          padding: "20px 22px",
          fontFamily: "var(--font-mono)",
          fontSize: 12.5,
          lineHeight: 1.85,
          color: "#c2c2c2",
        }}
      >
        <div style={{ border: "1px solid #262626", borderRadius: 8, padding: "11px 14px", marginBottom: 14, maxWidth: 540 }}>
          <div style={{ color: "#e6e6e6" }}>
            <span style={{ color: "#56b6c2" }}>&gt;_</span> OpenAI Codex <span style={{ color: "#5a5a5a" }}>v0.21</span>
          </div>
          <div style={{ color: "#6f6f6f", fontSize: 11, marginTop: 5 }}>
            model: gpt-5-codex &nbsp;&middot;&nbsp; scope: read-only &nbsp;&middot;&nbsp; mcp:{" "}
            <span style={{ color: "#73c991" }}>connectai</span>
          </div>
        </div>
        {v.showUser && (
          <div className="mkt-fade" style={{ marginBottom: 9, animation: "fade 200ms both" }}>
            <span style={{ color: "#56b6c2" }}>&rsaquo;</span>{" "}
            <span style={{ color: "#e6e6e6" }}>{v.fullQuery}</span>
          </div>
        )}
        {v.showTool && (
          <div className="mkt-fade" style={{ animation: "fade 200ms both" }}>
            <span style={{ color: "#56b6c2" }}>&bull;</span>{" "}
            <span style={{ color: "#e6e6e6" }}>connectai.query</span>
            <span style={{ color: "#8a8a8a" }}>(q: &ldquo;Acme Corp deal status&rdquo;)</span>
            {v.searching && (
              <>
                <span style={{ color: "#6f6f6f" }}> &middot; running</span>
                <Spinner style={{ width: 9, height: 9, border: "1.5px solid #2f2f2f", borderTopColor: "#56b6c2", marginLeft: 6 }} />
              </>
            )}
            {v.showSources && (
              <span style={{ color: "#73c991" }}> &middot; 5 sources &middot; 1.4s</span>
            )}
          </div>
        )}
        {v.showSources && (
          <>
            <div className="mkt-fade" style={{ animation: "fade 200ms both" }}>
              <span style={{ color: "#5a5a5a" }}>&nbsp;&nbsp;&#9492;</span>{" "}
              <span style={{ color: "#c98ad6" }}>slack:#deals</span>{" "}
              <span style={{ color: "#8a8a8a" }}>Dan, yesterday</span>
            </div>
            <div className="mkt-fade" style={{ animation: "fade 200ms both" }}>
              <span style={{ color: "#5a5a5a" }}>&nbsp;&nbsp;&#9492;</span>{" "}
              <span style={{ color: "#d69a6f" }}>granola:&ldquo;Acme Robotics QBR&rdquo;</span>
            </div>
            <div className="mkt-fade" style={{ animation: "fade 200ms both" }}>
              <span style={{ color: "#5a5a5a" }}>&nbsp;&nbsp;&#9492;</span>{" "}
              <span style={{ color: "#e8915a" }}>hubspot:deal</span>{" "}
              <span style={{ color: "#8a8a8a" }}>contract-sent</span> &nbsp;{" "}
              <span style={{ color: "#8a91f0" }}>linear:SSO-142</span>{" "}
              <span style={{ color: "#8a8a8a" }}>cleared</span> &nbsp;{" "}
              <span style={{ color: "#8c7bff" }}>stripe:invoice</span>{" "}
              <span style={{ color: "#8a8a8a" }}>pending</span>
            </div>
          </>
        )}
        {v.showAnswer && (
          <div style={{ marginTop: 9, color: "#d2d2d2", whiteSpace: "pre-wrap", lineHeight: 1.72 }}>
            {v.answerText}
            {v.answerStreaming && (
              <Caret style={{ width: 7, height: 14, background: "#d2d2d2", marginLeft: 1 }} />
            )}
          </div>
        )}
        {v.showActions && (
          <div style={{ marginTop: 11, display: "flex", flexDirection: "column", gap: 3 }}>
            <div>
              <span style={{ color: "#56b6c2" }}>&bull;</span> synthesized{" "}
              <span style={{ color: "#e6e6e6" }}>5 sources</span> &rarr; 1 grounded record{" "}
              <span style={{ color: "#5a5a5a" }}>(read-only &middot; as of 2m)</span>
            </div>
            {v.a2Done && (
              <div className="mkt-fade" style={{ marginTop: 6, color: "#8a8a8a", animation: "fade 240ms both" }}>
                <span style={{ color: "#56b6c2" }}>&bull;</span> shared with every agent on{" "}
                <span style={{ color: "#73c991" }}>connectai</span> mcp{" "}
                <span style={{ color: "#5a5a5a" }}>&middot; connectai never writes to your tools</span>
              </div>
            )}
          </div>
        )}
      </div>
      {/* Input */}
      <div style={{ padding: "10px 16px 14px", fontFamily: "var(--font-mono)" }}>
        <div style={{ border: "1px solid #2c2c2c", borderRadius: 8, background: "#141414", padding: "10px 13px", display: "flex", alignItems: "center", gap: 9 }}>
          <span style={{ color: "#56b6c2", fontSize: 13 }}>&rsaquo;</span>
          <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: "#e0e0e0", whiteSpace: "nowrap", overflow: "hidden" }}>
            {v.composerText}
            {v.showCaret && <Caret style={{ width: 7, height: 14, background: "#56b6c2" }} />}
            {v.composerEmpty && <span style={{ color: "#5a5a5a" }}>Ask Codex to do something&hellip;</span>}
          </span>
        </div>
        <div style={{ display: "flex", gap: 18, marginTop: 7, padding: "0 4px", fontSize: 10.5, color: "#5a5a5a" }}>
          <span>&#9166; send</span>
          <span>/mcp servers</span>
          <span>/sources</span>
          <span style={{ marginLeft: "auto" }}>context 86%</span>
        </div>
      </div>
    </div>
  );
}

interface AgentWindowProps {
  v: AgentDemoValues;
}

export default function AgentWindow({ v }: AgentWindowProps) {
  function annStyle(active: boolean, idx: number): React.CSSProperties {
    return {
      padding: "18px 22px 6px",
      marginTop: -1,
      borderTop: `2px solid ${active ? "var(--accent)" : "transparent"}`,
      background: active
        ? "linear-gradient(180deg, var(--accent-faint), rgba(0,0,0,0) 82%)"
        : "transparent",
      transition: "border-color 300ms var(--ease), background 300ms var(--ease)",
      ...(idx > 0 ? { borderLeft: "1px solid var(--line)" } : {}),
    };
  }

  return (
    <section id="demo" style={{ position: "relative", overflow: "hidden", padding: "64px 24px 40px" }}>
      {/* Floating connector badges */}
      <div style={{ position: "absolute", inset: 0, zIndex: 0, pointerEvents: "none" }}>
        {v.badges.map((b) => (
          <div
            key={b.name}
            className="mkt-badge"
            style={{
              position: "absolute",
              top: b.top,
              left: b.left,
              width: 54,
              height: 54,
              borderRadius: 15,
              backgroundColor: "#fff",
              backgroundImage: `url('${b.imgUrl}')`,
              backgroundRepeat: "no-repeat",
              backgroundPosition: "center",
              backgroundSize: "27px 27px",
              border: "1px solid var(--line)",
              boxShadow: "var(--shadow-card)",
              opacity: 0,
              animation: `floatBadge ${b.duration} var(--ease) infinite`,
              animationDelay: b.delay,
              willChange: "transform, opacity",
            }}
          />
        ))}
      </div>

      {/* Hero copy */}
      <div style={{ position: "relative", zIndex: 2, maxWidth: 820, margin: "0 auto", textAlign: "center" }}>
        <h1
          className="mkt-hero"
          style={{
            fontFamily: "var(--font-serif)",
            fontWeight: 500,
            fontSize: 60,
            lineHeight: 1.03,
            letterSpacing: "-0.022em",
            color: "var(--fg-strong)",
            margin: 0,
          }}
        >
          Make your company queryable in{" "}
          <span style={{ fontStyle: "italic", color: "var(--accent)" }}>minutes.</span>
        </h1>
        <p
          style={{
            fontFamily: "var(--font-sans)",
            fontSize: 18,
            lineHeight: 1.55,
            color: "var(--fg-muted)",
            margin: "20px auto 0",
            maxWidth: 660,
          }}
        >
          Connect your tools. ConnectAI ingests and synthesizes the entities and relationships across them,
          and makes it all queryable from one system &mdash; with answers automatically rooted in citations.
        </p>
      </div>

      {/* Tab switcher */}
      <TabBar isCursor={v.isCursor} isClaude={v.isClaude} isCodex={v.isCodex} setTool={v.setTool} />

      {/* Agent window */}
      <div className="mkt-agent-window" style={{ position: "relative", zIndex: 2, width: "100%", maxWidth: 1060, margin: "0 auto" }}>
        {v.isCursor && <CursorWindow v={v} />}
        {v.isClaude && <ClaudeWindow v={v} />}
        {v.isCodex && <CodexWindow v={v} />}
      </div>

      {/* Three annotation cards */}
      <div
        className="mkt-ann-grid"
        style={{ position: "relative", zIndex: 2, maxWidth: 940, margin: "36px auto 0", display: "grid", gridTemplateColumns: "repeat(3, 1fr)", borderTop: "1px solid var(--line)" }}
      >
        <div style={annStyle(v.ann1Active, 0)}>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.1em", color: "var(--accent)" }}>01</span>
          <div style={{ fontFamily: "var(--font-sans)", fontSize: 14.5, fontWeight: 600, color: "var(--fg-strong)", marginTop: 8 }}>Your agent, your editor</div>
          <div style={{ fontSize: 13, lineHeight: 1.5, color: "var(--fg-muted)", marginTop: 5 }}>
            Ask from Cursor, Claude, or Codex. ConnectAI answers over MCP &mdash; no new app to learn.
          </div>
        </div>
        <div style={annStyle(v.ann2Active, 1)}>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.1em", color: "var(--accent)" }}>02</span>
          <div style={{ fontFamily: "var(--font-sans)", fontSize: 14.5, fontWeight: 600, color: "var(--fg-strong)", marginTop: 8 }}>Grounded in seconds</div>
          <div style={{ fontSize: 13, lineHeight: 1.5, color: "var(--fg-muted)", marginTop: 5 }}>
            It reads your real Slack and Granola history and replies with citations, fast.
          </div>
        </div>
        <div style={annStyle(v.ann3Active, 2)}>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.1em", color: "var(--accent)" }}>03</span>
          <div style={{ fontFamily: "var(--font-sans)", fontSize: 14.5, fontWeight: 600, color: "var(--fg-strong)", marginTop: 8 }}>One synthesized source of truth</div>
          <div style={{ fontSize: 13, lineHeight: 1.5, color: "var(--fg-muted)", marginTop: 5 }}>
            It unifies Slack, Granola, HubSpot and the rest into one cited answer every agent shares.
          </div>
        </div>
      </div>
    </section>
  );
}
