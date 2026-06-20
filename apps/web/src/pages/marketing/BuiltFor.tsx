export default function BuiltFor() {
  return (
    <section id="built" style={{ padding: "90px 24px 0" }}>
      <div style={{ maxWidth: 820, margin: "0 auto", textAlign: "center" }}>
        <span
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            fontWeight: 500,
            letterSpacing: "0.16em",
            textTransform: "uppercase",
            color: "var(--accent)",
          }}
        >
          For the AI-native startup
        </span>
        <h2
          style={{
            fontFamily: "var(--font-serif)",
            fontWeight: 500,
            fontSize: 44,
            lineHeight: 1.06,
            letterSpacing: "-0.02em",
            color: "var(--fg-strong)",
            margin: "14px 0 0",
          }}
        >
          Built for the AI-native startup.
        </h2>
        <p style={{ fontSize: 16.5, lineHeight: 1.55, color: "var(--fg-muted)", margin: "16px auto 0", maxWidth: 600 }}>
          You already run the company on agents &mdash; a CEO, a CMO, engineers &mdash; in tools like Paperclip.
          Every run queries ConnectAI over MCP for grounded, cited context, so your agents act on what&rsquo;s actually true.
        </p>
      </div>

      {/* Dark Paperclip dashboard */}
      <div
        className="mkt-built-dashboard"
        style={{
          maxWidth: 1020,
          margin: "46px auto 0",
          display: "flex",
          background: "#0a0c0b",
          border: "1px solid rgba(255,255,255,0.09)",
          borderRadius: 14,
          overflow: "hidden",
          boxShadow: "var(--shadow-pop)",
          textAlign: "left",
        }}
      >
        {/* Sidebar */}
        <div
          style={{
            width: 222,
            flexShrink: 0,
            background: "#0e100f",
            borderRight: "1px solid rgba(255,255,255,0.06)",
            padding: "14px 8px",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {/* Brand */}
          <div style={{ display: "flex", alignItems: "center", gap: 9, padding: "4px 8px 14px" }}>
            <span
              style={{
                width: 26,
                height: 26,
                borderRadius: 7,
                background: "#f97316",
                color: "#fff",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 13,
                fontWeight: 700,
                flexShrink: 0,
              }}
            >
              P
            </span>
            <span style={{ fontSize: 14, fontWeight: 600, color: "#f4f5f3" }}>Paperclip</span>
            <span style={{ marginLeft: "auto", color: "#626864" }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
                <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
              </svg>
            </span>
          </div>
          {/* Nav items */}
          {[
            {
              icon: (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
                  <path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                </svg>
              ),
              label: "New Issue",
            },
            {
              icon: (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
                  <rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" />
                  <rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" />
                </svg>
              ),
              label: "Dashboard",
              badge: (
                <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 5, fontFamily: "var(--font-mono)", fontSize: 9.5, color: "#5b9bf0" }}>
                  <span style={{ width: 5, height: 5, borderRadius: "50%", background: "#3b82f6" }} />1 live
                </span>
              ),
            },
            {
              icon: (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
                  <path d="M22 12h-6l-2 3h-4l-2-3H2" />
                  <path d="M5.5 5.5 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.5A2 2 0 0 0 16.7 4H7.3a2 2 0 0 0-1.8 1.5Z" />
                </svg>
              ),
              label: "Inbox",
            },
          ].map(({ icon, label, badge }) => (
            <div key={label} style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 10px", borderRadius: 7, color: "#b9beba", fontSize: 13, whiteSpace: "nowrap" }}>
              {icon}<span>{label}</span>{badge}
            </div>
          ))}

          {/* Projects section */}
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 9.5, letterSpacing: "0.14em", textTransform: "uppercase", color: "#626864", padding: "14px 10px 6px" }}>Projects</div>
          {[
            { color: "#ec4899", name: "Paperclip Documentation" },
            { color: "#3b82f6", name: "ClipHub" },
            { color: "#22c55e", name: "Paperclip App" },
            { color: "#a855f7", name: "Paperclip Website" },
          ].map(({ color, name }) => (
            <div key={name} style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 10px", color: "#a7aca8", fontSize: 12.5, whiteSpace: "nowrap" }}>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: color, flexShrink: 0 }} />
              <span>{name}</span>
            </div>
          ))}

          {/* Work section */}
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 9.5, letterSpacing: "0.14em", textTransform: "uppercase", color: "#626864", padding: "14px 10px 6px" }}>Work</div>
          {[
            {
              icon: (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
                  <circle cx="12" cy="12" r="9" /><path d="M12 8v8" />
                </svg>
              ),
              label: "Issues",
            },
            {
              icon: (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
                  <circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4" /><circle cx="12" cy="12" r="0.6" fill="currentColor" />
                </svg>
              ),
              label: "Goals",
            },
          ].map(({ icon, label }) => (
            <div key={label} style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 10px", borderRadius: 7, color: "#b9beba", fontSize: 13, whiteSpace: "nowrap" }}>
              {icon}<span>{label}</span>
            </div>
          ))}

          {/* Agents section */}
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 9.5, letterSpacing: "0.14em", textTransform: "uppercase", color: "#626864", padding: "14px 10px 6px" }}>Agents</div>
          {/* CEO */}
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 10px", borderRadius: 7, color: "#b9beba", fontSize: 13, whiteSpace: "nowrap" }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
              <path d="M3 8l4 4 5-7 5 7 4-4-2 11H5Z" />
            </svg>
            <span>CEO</span>
          </div>
          {/* CMO (active) */}
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 10px", borderRadius: 7, background: "#1d211f", color: "#f2f3f1", fontSize: 13, fontWeight: 500, whiteSpace: "nowrap" }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
              <circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
            </svg>
            <span>CMO</span>
            <span style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 5, fontFamily: "var(--font-mono)", fontSize: 9.5, color: "#5b9bf0" }}>
              <span style={{ width: 5, height: 5, borderRadius: "50%", background: "#3b82f6" }} />1 live
            </span>
          </div>
          {/* CTO */}
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 10px", borderRadius: 7, color: "#b9beba", fontSize: 13, whiteSpace: "nowrap" }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
              <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5" />
            </svg>
            <span>CTO</span>
          </div>
          {/* ClaudeCoder */}
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 10px", borderRadius: 7, color: "#b9beba", fontSize: 13, whiteSpace: "nowrap" }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
              <path d="m9 8-4 4 4 4M15 8l4 4-4 4" />
            </svg>
            <span>ClaudeCoder</span>
          </div>
          {/* CodexCoder */}
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 10px", borderRadius: 7, color: "#b9beba", fontSize: 13, whiteSpace: "nowrap" }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
              <path d="m9 8-4 4 4 4M15 8l4 4-4 4" />
            </svg>
            <span>CodexCoder</span>
          </div>
        </div>

        {/* Main content */}
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", background: "#0a0c0b" }}>
          {/* Breadcrumb */}
          <div style={{ display: "flex", alignItems: "center", gap: 7, padding: "13px 24px", borderBottom: "1px solid rgba(255,255,255,0.06)", fontSize: 12.5, color: "#7d827e" }}>
            <span>Agents</span>
            <span style={{ color: "#4d524e", display: "inline-flex" }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
                <path d="m9 18 6-6-6-6" />
              </svg>
            </span>
            <span style={{ color: "#dfe2df" }}>CMO</span>
          </div>
          <div style={{ padding: "22px 24px" }}>
            {/* CMO header */}
            <div style={{ display: "flex", alignItems: "center", gap: 15 }}>
              <span
                style={{
                  width: 54,
                  height: 54,
                  borderRadius: 12,
                  background: "#191c1a",
                  border: "1px solid rgba(255,255,255,0.08)",
                  color: "#cfd3cf",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" style={{ width: 22, height: 22 }}>
                  <circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
                </svg>
              </span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 24, fontWeight: 700, color: "#f4f5f3", lineHeight: 1.05 }}>CMO</div>
                <div style={{ fontSize: 12.5, color: "#7d827e", marginTop: 3, whiteSpace: "nowrap" }}>CMO &middot; Chief Marketing Officer</div>
              </div>
              <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
                {[
                  {
                    icon: (
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
                        <path d="M12 5v14M5 12h14" />
                      </svg>
                    ),
                    label: "Assign Task",
                  },
                  {
                    icon: (
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
                        <path d="m7 4 13 8-13 8Z" fill="currentColor" stroke="none" />
                      </svg>
                    ),
                    label: "Invoke",
                  },
                  {
                    icon: (
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
                        <rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none" />
                        <rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none" />
                      </svg>
                    ),
                    label: "Pause",
                  },
                ].map(({ icon, label }) => (
                  <span
                    key={label}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 7,
                      fontSize: 12.5,
                      color: "#dfe2df",
                      background: "#191c1a",
                      border: "1px solid rgba(255,255,255,0.1)",
                      borderRadius: 8,
                      padding: "7px 12px",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {icon}{label}
                  </span>
                ))}
                <span
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: 11,
                    color: "#63d398",
                    background: "rgba(46,160,67,0.14)",
                    borderRadius: 999,
                    padding: "5px 12px",
                    whiteSpace: "nowrap",
                  }}
                >
                  running
                </span>
                <span style={{ color: "#6b706c", display: "inline-flex", padding: 6 }}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ width: 15, height: 15, flexShrink: 0 }}>
                    <circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
                    <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
                    <circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
                  </svg>
                </span>
              </div>
            </div>

            {/* Latest Run */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", margin: "26px 0 12px" }}>
              <span style={{ fontSize: 15, fontWeight: 600, color: "#eceeec" }}>Latest Run</span>
              <span style={{ fontSize: 12.5, color: "#7d827e" }}>View details &rarr;</span>
            </div>
            <div style={{ background: "#141615", border: "1px solid rgba(255,255,255,0.07)", borderRadius: 12, padding: "16px 18px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <svg viewBox="0 0 24 24" fill="none" stroke="#46c47e" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ width: 16, height: 16 }}>
                  <circle cx="12" cy="12" r="9" /><path d="m8.5 12 2.5 2.5 4.5-5" />
                </svg>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: "#63d398", background: "rgba(46,160,67,0.16)", borderRadius: 5, padding: "2px 9px" }}>succeeded</span>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 12.5, color: "#80857f" }}>7b3e9a1</span>
                <span style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, color: "#6aa8ff", background: "rgba(59,130,246,0.16)", borderRadius: 5, padding: "2px 9px" }}>Timer</span>
                <span style={{ marginLeft: "auto", fontSize: 12.5, color: "#7d827e" }}>14m ago</span>
              </div>
              <div style={{ fontSize: 13.5, lineHeight: 1.55, color: "#c5c9c5", marginTop: 11 }}>
                Queried ConnectAI for Acme&rsquo;s Q3 status &mdash; 5 cited sources across Slack, Granola and HubSpot &mdash; and drafted the renewal outreach. Left it in the issue for review.
              </div>
            </div>

            {/* Stat cards */}
            <div
              className="mkt-stat-cards"
              style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 14, marginTop: 16 }}
            >
              {/* Run Activity */}
              <div style={{ background: "#141615", border: "1px solid rgba(255,255,255,0.07)", borderRadius: 12, padding: "15px 16px", display: "flex", flexDirection: "column" }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: "#eceeec" }}>Run Activity</div>
                <div style={{ fontSize: 11, color: "#7d827e", margin: "2px 0 12px" }}>Last 14 days</div>
                <div style={{ display: "flex", alignItems: "flex-end", gap: 5, height: 72 }}>
                  {[["35%", "#27a567"], ["55%", "#27a567"], ["40%", "#27a567"], ["100%", "#2bbd76"], ["30%", "#e0584e"], ["50%", "#27a567"], ["32%", "#e0584e"], ["60%", "#27a567"], ["45%", "#27a567"], ["72%", "#2bbd76"]].map(([h, bg], i) => (
                    <span key={i} style={{ flex: 1, height: h, background: bg, borderRadius: 2 }} />
                  ))}
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8, fontFamily: "var(--font-mono)", fontSize: 9.5, color: "#6b706c" }}>
                  <span>2/12</span><span>2/18</span><span>2/25</span>
                </div>
              </div>
              {/* Issues by Priority */}
              <div style={{ background: "#141615", border: "1px solid rgba(255,255,255,0.07)", borderRadius: 12, padding: "15px 16px", display: "flex", flexDirection: "column" }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: "#eceeec" }}>Issues by Priority</div>
                <div style={{ fontSize: 11, color: "#7d827e", margin: "2px 0 12px" }}>Last 14 days</div>
                <div style={{ display: "flex", alignItems: "flex-end", gap: 5, height: 72 }}>
                  {[["30%", "#d9a93f"], ["95%", "#d9a93f"], ["35%", "#2bbd76"], ["20%", "#d9a93f"], ["85%", "#d9a93f"], ["25%", "#2bbd76"], ["18%", "#d9a93f"], ["32%", "#5b615c"]].map(([h, bg], i) => (
                    <span key={i} style={{ flex: 1, height: h, background: bg, borderRadius: 2 }} />
                  ))}
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8, fontFamily: "var(--font-mono)", fontSize: 9.5, color: "#6b706c" }}>
                  <span>2/12</span><span>2/18</span><span>2/25</span>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 10 }}>
                  {[["#e0584e", "Critical"], ["#d9a93f", "High"], ["#2bbd76", "Medium"], ["#5b615c", "Low"]].map(([color, label]) => (
                    <span key={label as string} style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 10, color: "#8b908c" }}>
                      <span style={{ width: 6, height: 6, borderRadius: "50%", background: color as string }} />{label}
                    </span>
                  ))}
                </div>
              </div>
              {/* Issues by Status */}
              <div style={{ background: "#141615", border: "1px solid rgba(255,255,255,0.07)", borderRadius: 12, padding: "15px 16px", display: "flex", flexDirection: "column" }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: "#eceeec" }}>Issues by Status</div>
                <div style={{ fontSize: 11, color: "#7d827e", margin: "2px 0 12px" }}>Last 14 days</div>
                <div style={{ display: "flex", alignItems: "flex-end", gap: 5, height: 72 }}>
                  {[["40%", "#2bbd76"], ["70%", "#2bbd76"], ["45%", "#2bbd76"], ["95%", "#2bbd76"], ["50%", "#2bbd76"], ["62%", "#2bbd76"], ["42%", "#2bbd76"], ["78%", "#2bbd76"]].map(([h, bg], i) => (
                    <span key={i} style={{ flex: 1, height: h, background: bg, borderRadius: 2 }} />
                  ))}
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8, fontFamily: "var(--font-mono)", fontSize: 9.5, color: "#6b706c" }}>
                  <span>2/12</span><span>2/18</span><span>2/25</span>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 10 }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 10, color: "#8b908c" }}>
                    <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#2bbd76" }} />Done
                  </span>
                </div>
              </div>
              {/* Success Rate */}
              <div style={{ background: "#141615", border: "1px solid rgba(255,255,255,0.07)", borderRadius: 12, padding: "15px 16px", display: "flex", flexDirection: "column" }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: "#eceeec" }}>Success Rate</div>
                <div style={{ fontSize: 11, color: "#7d827e", margin: "2px 0 12px" }}>Last 14 days</div>
                <div style={{ display: "flex", alignItems: "flex-end", gap: 5, height: 72 }}>
                  {[["80%", "#2bbd76"], ["90%", "#2bbd76"], ["70%", "#d9a93f"], ["100%", "#2bbd76"], ["85%", "#2bbd76"], ["60%", "#e0584e"], ["90%", "#2bbd76"], ["80%", "#d9a93f"], ["95%", "#2bbd76"], ["85%", "#2bbd76"]].map(([h, bg], i) => (
                    <span key={i} style={{ flex: 1, height: h, background: bg, borderRadius: 2 }} />
                  ))}
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8, fontFamily: "var(--font-mono)", fontSize: 9.5, color: "#6b706c" }}>
                  <span>2/12</span><span>2/18</span><span>2/25</span>
                </div>
              </div>
            </div>

            {/* Recent Issues */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", margin: "24px 0 10px" }}>
              <span style={{ fontSize: 15, fontWeight: 600, color: "#eceeec" }}>Recent Issues</span>
              <span style={{ fontSize: 12.5, color: "#7d827e" }}>See All &rarr;</span>
            </div>
            <div style={{ border: "1px solid rgba(255,255,255,0.07)", borderRadius: 12, overflow: "hidden" }}>
              {[
                ["PAP-104", "Draft the Acme Q3 renewal outreach"],
                ["PAP-98", "Refresh the launch positioning on the website"],
                ["PAP-71", "Prep the weekly investor update from metrics"],
                ["PAP-52", "Summarize churn-risk accounts for the team"],
              ].map(([id, title]) => (
                <div
                  key={id as string}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 16,
                    padding: "12px 16px",
                    borderBottom: "1px solid rgba(255,255,255,0.05)",
                  }}
                >
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "#666b67", flexShrink: 0, width: 52 }}>{id}</span>
                  <span style={{ fontSize: 13, color: "#dfe2df", flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</span>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 10.5, color: "#63d398", background: "rgba(46,160,67,0.16)", borderRadius: 5, padding: "2px 9px", flexShrink: 0 }}>done</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
