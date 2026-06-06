/**
 * OnboardingPage: the connect screen, styled to the Claude Design handoff
 * (.onb-card). Shown to a new account right after signup: connecting is how the
 * brain gets seeded.
 *
 * Connect reuses the real F4 OAuth authorize route (a top-level navigation that
 * carries the httpOnly __session cookie); returns to /onboarding so the row
 * flips to connected. "Enter ConnectAI" / "Skip for now" go to the feed.
 *
 * PRIVACY: provider + status only, never a mailbox address or display name.
 * No em dashes (CLAUDE.md).
 */

import { useNavigate } from "react-router-dom";

import connectaiMark from "@/assets/connectai-mark.svg";
import { Icon, type IconName } from "@/components/icons";
import { useAsync } from "@/hooks/useAsync";
import { apiBaseUrl } from "@/services/api";
import { listConnections } from "@/services/generated/api-client";
import type { Connections } from "@/services/generated/api-types";

type Provider = Connections["connections"][number]["provider"];

const TOOLS: ReadonlyArray<{ slug: string; provider: Provider; icon: IconName; name: string }> = [
  { slug: "gmail", provider: "GMAIL", icon: "mail", name: "Gmail" },
  { slug: "google-calendar", provider: "GOOGLE_CALENDAR", icon: "calendar", name: "Google Calendar" },
];

function authorizeUrl(slug: string): string {
  return `${apiBaseUrl}/oauth/${slug}/authorize?returnTo=${encodeURIComponent("/onboarding")}`;
}

export default function OnboardingPage() {
  const navigate = useNavigate();
  // Full-screen top-level route (no app shell). Auth is enforced by the API:
  // listConnections 401s if unauthenticated, and the global handler routes to
  // /login. We deliberately do NOT redirect on a transient unauthenticated
  // status here (it would race a page reload while Firebase restores the
  // session and bounce an authed user to /login then /dashboard).
  const { data } = useAsync((signal) => listConnections({ signal }), []);
  const statusByProvider = new Map((data?.connections ?? []).map((c) => [c.provider, c.status]));
  const isConnected = (p: Provider) => statusByProvider.get(p) === "READY";

  return (
    <div className="onb">
      <div className="onb-card">
        <div className="onb-brand">
          <img src={connectaiMark} alt="" />
          <span className="wm">
            Connect<b>AI</b>
          </span>
        </div>
        <h1>
          Connect the tools you already <em>use.</em>
        </h1>
        <p className="lead">
          ConnectAI learns your business and starts surfacing what needs doing. You approve everything,
          nothing sends without your tap.
        </p>

        {TOOLS.map((t) => {
          const connected = isConnected(t.provider);
          return (
            <div className={`tool-row${connected ? " connected" : ""}`} key={t.slug} data-testid={`onboarding-${t.slug}`}>
              <div className="ic">
                <Icon name={t.icon} size={18} stroke={1.8} />
              </div>
              <div>
                <div className="nm">{t.name}</div>
                <div className="sub">{connected ? "Connected, reading your last 90 days" : "One-click sign-in"}</div>
              </div>
              <div className="act">
                {connected ? (
                  <span className="st ok">
                    <span className="dot" />
                    Connected
                  </span>
                ) : (
                  <button
                    className="btn btn-primary"
                    data-testid={`onboarding-connect-${t.slug}`}
                    onClick={() => window.location.assign(authorizeUrl(t.slug))}
                    type="button"
                  >
                    Connect
                  </button>
                )}
              </div>
            </div>
          );
        })}

        <button
          className="tool-row"
          onClick={() => navigate("/connections")}
          type="button"
          style={{ width: "100%", textAlign: "left", background: "transparent", cursor: "pointer" }}
        >
          <div className="ic">
            <Icon name="plug" size={18} stroke={1.8} />
          </div>
          <div>
            <div className="nm">Add another tool</div>
            <div className="sub">Slack, Notion, Granola, and more</div>
          </div>
          <div className="act">
            <Icon name="chevron" size={16} />
          </div>
        </button>

        <div className="onb-foot">
          <button className="skip" onClick={() => navigate("/dashboard")} type="button">
            Skip for now
          </button>
          <button
            className="btn btn-primary btn-lg"
            data-testid="onboarding-enter"
            onClick={() => navigate("/dashboard")}
            type="button"
          >
            Enter ConnectAI
            <Icon name="arrow" size={14} stroke={2} />
          </button>
        </div>
      </div>
    </div>
  );
}
