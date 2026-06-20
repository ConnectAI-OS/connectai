/**
 * MarketingPage: the redesigned marketing landing page.
 *
 * Faithfully ports Marketing.dc.html into React. The agent demo state machine
 * (DCLogic) lives in marketing/useAgentDemo.ts; each section is its own
 * component under marketing/.
 *
 * Lifecycle: forces light theme + marketing data-page attribute while mounted,
 * restores user preference on unmount (matching prior implementation).
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useMemo } from "react";

import { usePublicGetStartedPath } from "@/features/auth/getStartedPath";
import { readStoredMode } from "@/context/ThemeModeContext";

import "./marketing/marketing.css";
import { useAgentDemo } from "./marketing/useAgentDemo";
import Header from "./marketing/Header";
import AgentWindow from "./marketing/AgentWindow";
import BuiltFor from "./marketing/BuiltFor";
import Pricing from "./marketing/Pricing";
import Comparison from "./marketing/Comparison";
import Faq from "./marketing/Faq";
import Footer from "./marketing/Footer";

export default function MarketingPage() {
  const getStartedPath = usePublicGetStartedPath();

  // Force light theme + marketing page marker while mounted
  useEffect(() => {
    document.documentElement.dataset.page = "marketing";
    document.documentElement.dataset.theme = "light";

    return () => {
      delete document.documentElement.dataset.page;
      document.documentElement.dataset.theme = readStoredMode();
    };
  }, []);

  // Detect prefers-reduced-motion to skip animation and show settled state
  const reducedMotion = useMemo(
    () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
    [],
  );

  const demo = useAgentDemo(reducedMotion);

  return (
    <div
      className="mkt-page"
      data-theme="light"
      style={{ "--accent": "#256d5a" } as React.CSSProperties}
    >
      <div style={{ minHeight: "100vh", background: "var(--bg)", color: "var(--fg)", fontFamily: "var(--font-sans)" }}>
        <Header getStartedPath={getStartedPath} />
        <AgentWindow v={demo} />
        <BuiltFor />
        <Pricing getStartedPath={getStartedPath} />
        <Comparison />
        <Faq faqs={demo.faqs} />
        <Footer />
      </div>
    </div>
  );
}
