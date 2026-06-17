/**
 * DocsPage: the public /docs route + chrome (CON-141), built from the approved
 * CON-126 mockup on the shared @connectai/ui token layer (.docs-* classes in
 * index.css). Left-nav + serif content + right-rail on-page TOC, with a docs
 * topbar (brand, Cmd-K search affordance, GitHub, Get started), breadcrumb, and a
 * prev/next pager. Content bodies are markdown authored by DocsEngineer (CON-142)
 * into src/content/docs/pages/<slug>.md; the nav tree lives in content/docs/docsNav.
 *
 * Responsive (mirrors the CON-117 console pattern): at mobile widths the left-nav
 * and TOC collapse behind a sticky "Menu" bar and the content goes full width.
 * matchMedia is read defensively (jsdom has no matchMedia by default), and the
 * TOC active-section IntersectionObserver is guarded the same way.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";

import {
  docsNav,
  docsLivePagesFlat,
  findDocGroup,
  findDocNavPage,
  DOCS_DEFAULT_SLUG,
} from "@/content/docs/docsNav";
import { getDocPage } from "@/content/docs";
import type { DocBlock, InlineNode, ParsedDoc } from "@/content/docs/docsMarkdown";
import { readStoredMode } from "@/context/ThemeModeContext";
import { usePublicGetStartedPath } from "@/features/auth/getStartedPath";

const GITHUB_URL = "https://github.com/connectai/connectai";
const MOBILE_QUERY = "(max-width: 860px)";

/** Defensive media-query hook: false when matchMedia is unavailable (jsdom). */
function useIsMobile(query: string): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mql = window.matchMedia(query);
    const onChange = () => setIsMobile(mql.matches);
    onChange();
    // addEventListener is the modern API; fall back to addListener for older jsdom.
    if (mql.addEventListener) {
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, [query]);

  return isMobile;
}

/** Track which TOC section is in view (IntersectionObserver, guarded for jsdom). */
function useActiveSection(ids: string[]): string {
  const [active, setActive] = useState<string>("");

  useEffect(() => {
    setActive((current) => current || ids[0] || "");
    if (typeof IntersectionObserver === "undefined" || ids.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target.id) setActive(visible[0].target.id);
      },
      { rootMargin: "-80px 0px -70% 0px", threshold: 0 },
    );

    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [ids.join("|")]); // eslint-disable-line react-hooks/exhaustive-deps

  return active;
}

function InlineText({ nodes }: { nodes: InlineNode[] }) {
  return (
    <>
      {nodes.map((node, index) => {
        if (node.type === "strong") return <strong key={index}>{node.value}</strong>;
        if (node.type === "code") return <code key={index}>{node.value}</code>;
        if (node.type === "link") {
          const internal = node.href.startsWith("/");
          return internal ? (
            <Link key={index} className="inline" to={node.href}>
              {node.value}
            </Link>
          ) : (
            <a
              key={index}
              className="inline"
              href={node.href}
              target="_blank"
              rel="noreferrer"
            >
              {node.value}
            </a>
          );
        }
        return <span key={index}>{node.value}</span>;
      })}
    </>
  );
}

function DocBlocks({ blocks }: { blocks: DocBlock[] }) {
  return (
    <>
      {blocks.map((block, index) => {
        if (block.type === "heading") {
          return block.level === 2 ? (
            <h2 key={index} id={block.id}>
              {block.text}
            </h2>
          ) : (
            <h3 key={index} id={block.id}>
              {block.text}
            </h3>
          );
        }
        if (block.type === "callout") {
          return (
            <div className="callout" key={index}>
              <span className="callout-mark" aria-hidden="true" />
              <div>
                <InlineText nodes={block.nodes} />
              </div>
            </div>
          );
        }
        if (block.type === "code") {
          return (
            <div className="code" key={index}>
              <div className="bar">
                <span className="dot" />
                <span className="dot" />
                <span className="dot" />
                {block.lang ? <span className="lang">{block.lang}</span> : null}
              </div>
              <pre>
                <code>{block.code}</code>
              </pre>
            </div>
          );
        }
        if (block.type === "table") {
          return (
            <div className="docs-table-wrap" key={index}>
              <table className="docs-table">
                <thead>
                  <tr>
                    {block.headers.map((cell, cellIndex) => (
                      <th key={cellIndex}>
                        <InlineText nodes={cell} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rowIndex) => (
                    <tr key={rowIndex}>
                      {row.map((cell, cellIndex) => (
                        <td key={cellIndex}>
                          <InlineText nodes={cell} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (block.type === "list") {
          const List = block.ordered ? "ol" : "ul";
          return (
            <List key={index}>
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>
                  <InlineText nodes={item} />
                </li>
              ))}
            </List>
          );
        }
        return (
          <p key={index}>
            <InlineText nodes={block.nodes} />
          </p>
        );
      })}
    </>
  );
}

function DocsTopbar() {
  const getStartedPath = usePublicGetStartedPath();

  return (
    <header className="docs-topbar">
      <Link className="query-marketing-brand" to="/">
        <span className="mark">C</span>
        <span>
          Connect<b>AI</b> <span className="docs-brand-tag">Docs</span>
        </span>
      </Link>
      <button
        type="button"
        className="docs-search"
        disabled
        aria-label="Search the docs (coming soon)"
        title="Search is coming soon"
      >
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        Search the docs
        <span className="kbd">{"⌘K"}</span>
      </button>
      <div className="docs-topbar-links">
        <a className="query-docs-button" href={GITHUB_URL} target="_blank" rel="noreferrer">
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M12 .5C5.6.5.5 5.6.5 12c0 5.1 3.3 9.4 7.9 10.9.6.1.8-.2.8-.5v-1.8c-3.2.7-3.9-1.5-3.9-1.5-.5-1.3-1.3-1.7-1.3-1.7-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.7 1.3 3.4 1 .1-.8.4-1.3.7-1.6-2.6-.3-5.3-1.3-5.3-5.7 0-1.3.5-2.3 1.2-3.1-.1-.3-.5-1.5.1-3.1 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.6 1.6.2 2.8.1 3.1.8.8 1.2 1.8 1.2 3.1 0 4.4-2.7 5.4-5.3 5.7.4.4.8 1.1.8 2.2v3.3c0 .3.2.6.8.5 4.6-1.5 7.9-5.8 7.9-10.9C23.5 5.6 18.4.5 12 .5z" />
          </svg>
          GitHub
        </a>
        <Link className="query-nav-button" to={getStartedPath}>
          Get started
        </Link>
      </div>
    </header>
  );
}

function DocsNav({ activeSlug, onNavigate }: { activeSlug: string; onNavigate?: () => void }) {
  return (
    <>
      {docsNav.map((group) => (
        <div className="group" key={group.label}>
          <p className="group-label">{group.label}</p>
          {group.pages.map((page) => {
            if (page.phase !== "v1") {
              // Deferred (P2) pages are shown for IA completeness but are not yet
              // authored, so they are non-navigable with a muted "soon" badge.
              return (
                <span className="docs-nav-soon" key={page.slug} aria-disabled="true">
                  {page.navLabel}
                  <span className="pill">soon</span>
                </span>
              );
            }
            return (
              <Link
                key={page.slug}
                to={`/docs/${page.slug}`}
                className={page.slug === activeSlug ? "is-active" : undefined}
                aria-current={page.slug === activeSlug ? "page" : undefined}
                onClick={onNavigate}
              >
                {page.navLabel}
              </Link>
            );
          })}
        </div>
      ))}
    </>
  );
}

function DocsContent({ slug, doc }: { slug: string; doc: ParsedDoc }) {
  const group = findDocGroup(slug);
  const tocIds = doc.toc.map((entry) => entry.id);
  const activeSection = useActiveSection(tocIds);

  // Prev/next over the live (v1) funnel order.
  const liveIndex = docsLivePagesFlat.findIndex((page) => page.slug === slug);
  const prev = liveIndex > 0 ? docsLivePagesFlat[liveIndex - 1] : undefined;
  const next =
    liveIndex >= 0 && liveIndex < docsLivePagesFlat.length - 1
      ? docsLivePagesFlat[liveIndex + 1]
      : undefined;

  return (
    <>
      <article className="docs-content">
        {group ? (
          <p className="docs-breadcrumb">
            <b>{group.label}</b> &nbsp;/&nbsp; {doc.title}
          </p>
        ) : null}
        {doc.eyebrow ? <p className="docs-eyebrow">{doc.eyebrow}</p> : null}
        <h1>{doc.title}</h1>

        <DocBlocks blocks={doc.blocks} />

        {prev || next ? (
          <nav className="pager" aria-label="Page navigation">
            {prev ? (
              <Link className="prev" to={`/docs/${prev.slug}`}>
                <span className="dir">Previous</span>
                <span className="ttl">{"←"} {prev.navLabel}</span>
              </Link>
            ) : (
              <span />
            )}
            {next ? (
              <Link className="next" to={`/docs/${next.slug}`}>
                <span className="dir">Next</span>
                <span className="ttl">{next.navLabel} {"→"}</span>
              </Link>
            ) : (
              <span />
            )}
          </nav>
        ) : null}
      </article>

      <aside className="docs-toc" aria-label="On this page">
        <p className="label">On this page</p>
        {doc.toc.map((entry) => (
          <a
            key={entry.id}
            href={`#${entry.id}`}
            className={entry.id === activeSection ? "is-active" : undefined}
          >
            {entry.text}
          </a>
        ))}
      </aside>
    </>
  );
}

function DocsMissing({ slug }: { slug: string }) {
  const navPage = findDocNavPage(slug);
  return (
    <article className="docs-content">
      <p className="docs-eyebrow">Not found</p>
      <h1>{navPage ? `${navPage.navLabel} is coming soon.` : "That page is not live."}</h1>
      <p>
        {navPage
          ? "This section is part of the docs roadmap and is being written. In the meantime, start from the Introduction."
          : "We could not find that docs page. Start from the Introduction."}
      </p>
      <p>
        <Link className="inline" to={`/docs/${DOCS_DEFAULT_SLUG}`}>
          Go to the Introduction
        </Link>
      </p>
    </article>
  );
}

export default function DocsPage() {
  const params = useParams();
  const slug = params.slug ?? DOCS_DEFAULT_SLUG;
  const isMobile = useIsMobile(MOBILE_QUERY);
  const [navOpen, setNavOpen] = useState(false);

  const doc = getDocPage(slug);
  const group = findDocGroup(slug);

  useEffect(() => {
    document.documentElement.dataset.page = "marketing";
    document.documentElement.dataset.theme = "light";
    return () => {
      delete document.documentElement.dataset.page;
      document.documentElement.dataset.theme = readStoredMode();
    };
  }, []);

  useEffect(() => {
    document.title = doc ? `${doc.title} | ConnectAI Docs` : "ConnectAI Docs";
  }, [doc]);

  // Close the mobile nav drawer whenever we leave mobile or change page.
  useEffect(() => {
    setNavOpen(false);
  }, [slug, isMobile]);

  return (
    <div className="docs-shell" data-testid="docs-shell">
      <DocsTopbar />

      {isMobile ? (
        <div className="docs-mobilebar">
          <button
            type="button"
            className="menu-btn"
            aria-expanded={navOpen}
            aria-controls="docs-mobile-nav"
            onClick={() => setNavOpen((open) => !open)}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
              <path d="M3 6h18M3 12h18M3 18h18" />
            </svg>
            Menu
          </button>
          <span className="crumb">
            {group ? `${group.label} / ` : ""}
            {doc ? doc.title : slug}
          </span>
        </div>
      ) : null}

      {isMobile && navOpen ? (
        <nav id="docs-mobile-nav" className="docs-nav docs-nav--drawer" aria-label="Docs navigation">
          <DocsNav activeSlug={slug} onNavigate={() => setNavOpen(false)} />
        </nav>
      ) : null}

      <div className="docs-layout">
        {!isMobile ? (
          <nav className="docs-nav" aria-label="Docs navigation">
            <DocsNav activeSlug={slug} />
          </nav>
        ) : null}

        {doc ? <DocsContent slug={slug} doc={doc} /> : <DocsMissing slug={slug} />}
      </div>
    </div>
  );
}
