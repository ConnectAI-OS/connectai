/**
 * Mermaid diagram renderer for the docs (CON docs streamline). The `mermaid`
 * library is heavy and browser-only, so it is loaded lazily (a dynamic import,
 * code-split out of the main bundle) and only invoked inside an effect. Until the
 * SVG is ready, and in any environment where rendering fails (jsdom under test, an
 * unparseable diagram), the raw diagram source is shown so content is never lost.
 *
 * No em dashes (CLAUDE.md).
 */
import { useEffect, useRef, useState } from "react";

type MermaidApi = {
  initialize: (config: Record<string, unknown>) => void;
  render: (id: string, code: string) => Promise<{ svg: string }>;
};

let mermaidPromise: Promise<MermaidApi> | null = null;

/** Load + initialize mermaid once, shared across every diagram on the page. */
function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then((mod) => {
      const mermaid = mod.default as unknown as MermaidApi;
      mermaid.initialize({
        startOnLoad: false,
        theme: "neutral",
        securityLevel: "strict",
        fontFamily: "inherit",
      });
      return mermaid;
    });
  }
  return mermaidPromise;
}

let renderSeq = 0;

export default function Mermaid({ code }: { code: string }) {
  const [svg, setSvg] = useState<string>("");
  const [failed, setFailed] = useState(false);
  const idRef = useRef<string>("");

  useEffect(() => {
    let cancelled = false;
    renderSeq += 1;
    idRef.current = `docs-mermaid-${renderSeq}`;
    setSvg("");
    setFailed(false);
    loadMermaid()
      .then((mermaid) => mermaid.render(idRef.current, code))
      .then(({ svg: rendered }) => {
        if (!cancelled) setSvg(rendered);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [code]);

  if (svg) {
    return (
      <figure
        className="docs-figure docs-mermaid"
        // The SVG comes from mermaid with securityLevel: "strict".
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    );
  }

  return (
    <figure className={`docs-figure docs-mermaid is-pending${failed ? " is-failed" : ""}`}>
      <pre className="docs-mermaid-src">{code}</pre>
    </figure>
  );
}
