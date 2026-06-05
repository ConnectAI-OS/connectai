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

import { useEffect } from "react";
import { useNavigate } from "react-router-dom";

import connectaiMark from "@/assets/connectai-mark.svg";
import { Icon, type IconName } from "@/components/icons";
import { useAuth } from "@/context/AuthContext";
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
  const { status } = useAuth();

  // D3: flow trigger. This screen is shown POST-SIGNUP only (SignupPage navigates
  // here after provisioning). We deliberately do NOT auto-redirect a returning,
  // unconnected workspace here: a login always lands on /dashboard, and the
  // owner reaches connect management via /connections. Forcing onboarding on
  // every unconnected login would annoy returning users and add a redirect race.
  //
  // D3: hard-reload race hardening. A hard reload of /onboarding restores the
  // Firebase session asynchronously (status starts "loading"). We GATE the
  // listConnections fetch on an authenticated status so a token-less call cannot
  // 401 and bounce the owner through /login -> /dashboard, losing this screen.
  // Once auth settles unauthenticated, we route to /login explicitly.
  useEffect(() => {
    if (status === "unauthenticated") navigate("/login", { replace: true });
  }, [status, navigate]);

  const { data, error } = useAsync(
    (signal) => (status === "authenticated" ? listConnections({ signal }) : Promise.resolve(null)),
    [status],
  );
  const statusByProvider = new Map((data?.connections ?? []).map((c) => [c.provider, c.status]));
  const isConnected = (p: Provider) => statusByProvider.get(p) === "READY";

  // While the session restores (hard reload), hold a deterministic, capturable
  // loading state instead of flashing the connect rows or racing a redirect. Gate
  // on `!data && !error` (not `loading`): there is a one-render window on the
  // loading -> authenticated transition where useAsync's loading is briefly false
  // before the effect re-runs, which would flash the connect rows. Holding until
  // data arrives closes that flash, and falling through on error still degrades to
  // the (correct, all-unconnected) rows rather than hanging.
  if (status === "loading" || (status === "authenticated" && !data && !error)) {
    return (
      <div className="onb" data-testid="onboarding-loading">
        <div className="onb-card">
          <div className="onb-brand">
            <img src={connectaiMark} alt="" />
            <span className="wm">
              Connect<b>AI</b>
            </span>
          </div>
          <p className="lead">Getting your workspace ready...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="onb" data-testid="onboarding-screen">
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
