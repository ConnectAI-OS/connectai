# Pitch Deck MVP-0 Redesign

Date: 2026-06-01
Branch: `deck/mvp0-redesign`
Status: spec for review

## Goal

Update `pitch/cobrain/main.html` (the recommended pre-seed deck) to: reflect the current MVP-0 scope, tighten the narrative to a ForumVC-aligned structure, elevate the visual design via `/emil-design-eng` and `/impeccable`, add a founder/team slide, and reinforce the market data with stronger primary sources.

Scope is the **main deck + index only**. The three alternate framings (visionary, roi, platform) are deferred to a follow-up.

## Decisions (locked with founder)

1. **Structure:** Forum Ventures "Eureka Moment" template (`https://www.forumvc.com/playbooks/pitch-decks-that-raise-guide`): Team, Aha Moment, Impact, Vision, Solution, Market, Traction. Preceded by a slim title cover. Eight slides, under Forum's ~10-page limit, light on product detail, no unproven points left hanging. The aha is the YC talk: every company that wants a self-improving loop builds it by hand, and there is no commodity for it.
2. **Design depth:** Elevate the existing warm-editorial system (paper palette, Inter, green/gold accents). No new aesthetic direction. Apply Emil Kowalski polish + impeccable hierarchy/spacing/motion restraint ("Intercom-clean," per Forum).
3. **Scope:** `pitch/cobrain/main.html`, `pitch/cobrain/deck.css`, `pitch/cobrain/deck.js`, `pitch/cobrain/index.html`, and the `pitch/cobrain/main.md` source. No changes to visionary/roi/platform.

## Target structure (8 slides: cover + Eureka 7)

| # | Slide | One idea | Folds in |
|---|-------|----------|----------|
| 1 | Cover | One-line value prop + pre-seed/MVP-0 framing | (title card) |
| 2 | **Team** | The hard parts are already built, in production, by these two founders | founder-market-fit proof strip |
| 3 | **Aha Moment** | Every company builds the self-improving loop by hand; no one sells the result | the missing 5th layer + competitive white space |
| 4 | **Impact** | Commoditize the engineer who improves the system; the company improves while you sleep | moat (the improvement state is the asset) |
| 5 | **Vision** | Make the self-improving company a building block any owner can buy | business model (service not seats) + ephemeral-software/durable-brain |
| 6 | **Solution** | Connect -> derive -> notice -> propose -> learn; managed, customer manages nothing | product (one take-action example) + connections + trust |
| 7 | **Market** | Reachable SAM + the buyer already believes the thesis (refreshed data) | why-now data + Census floor |
| 8 | **Traction** | Pre-revenue, but the hard parts ship in production; the round assembles the loop | MVP-0/1/2 roadmap + metrics + the ask |

Forum's Eureka order leads with Team and ends on Traction. Per Forum's rules (~10 pages, light product, no unproven points, no separate competition slide at pre-seed), the former standalone slides (thesis, missing-layer, product, competitive white space, moat, business model, fundraise plan, ask) are folded into the seven sections above rather than dropped. Net: 14 -> 8 slides.

## Slide 4: Team (new)

Headline framing: **"We are not raising to build the hard parts. We already built them, in production, separately. CoBrain assembles them."**

Two founder cards plus a "founder-market fit" proof strip.

**Joi Thorarensen — CEO / CTO (technical).**
- Principal Software Engineer, SS&C Intralinks: owned the platform behind a $20M+ ARR alternative-investments SaaS; built a production data-ingestion + AI-transformation pipeline (12+ integrations, ~1M LP docs/yr) and helped stand up its RAG pipeline before RAG was mainstream.
- MCP / agentic platform architecture (hexagonal, FastMCP) optimized for AI-native workflows.
- Prior startup Stafr: built the credential vault on self-hosted Infisical (the session vault CoBrain lifts) and conversational provisioning.
- Northeastern, BS Computer Science.

**Sebastian Tommasi — COO / CMO (technical).**
- Secure-systems engineering: firewall rule engine + networking module for LionOS, a secure embedded OS (Trustworthy Systems).
- Regulated-industry operations: cGMP production chemist with a 100% audit-success record (Cambridge Isotope) — underwrites CoBrain's privacy-as-a-feature trust posture.
- Full-stack builder (Bike2Beans, Chem Tools, MERN LMS); career-switcher (Chemistry -> CS master's, Northeastern, 3.9 GPA).

**Founder-market-fit proof strip** (maps each CoBrain hard part to a thing a founder already shipped):
- Company Brain (ingestion + RAG) -> Joi shipped ~1M docs/yr in production.
- Session vault (Infisical) -> Joi already built it at Stafr.
- Agent/tool layer (MCP) -> Joi built MCP-native platform architecture.
- Trust & governance posture -> Sebastian's secure-OS + cGMP-audit background.

Names are real and approved for the slide. LinkedIn: Sebastian `https://www.linkedin.com/in/sebastian-tommasi/`. (Joi's LinkedIn/links TBD — leave a slot or omit; do not invent URLs.)

## Slide 7: Market + Why Now data refresh

Keep the three current primary citations (all verified current): SBA 36.2M (2025), US Chamber 58% (2025), Gartner 40%-by-2026. Reinforce with:
- **US Census BTOS** AI-use supplement (government floor, 17-20%) — pre-empts "survey numbers are inflated."
- **Intuit QuickBooks** April 2025: **10% of small businesses already use AI agents** — bridges directly to CoBrain's agent thesis.
- **Gartner** companion: agentic AI ~30% of enterprise app software revenue, **>$450B by 2035**.
- Optional productivity anchor: **Stanford AI Index 2026** / **McKinsey State of AI** for the leaner-companies / revenue-per-employee beat (replace the unsourced "5x rev/employee" line with a cited figure or attribute it as a market observation).

Tighten Gartner wording to "40% by 2026, up from less than 5% in **2025**" (the baseline year is 2025, not "today"). Frame the market as **SAM** (reachable owner-operator SMBs), not raw TAM. All source links go in the existing `.sources` footer; verify each resolves.

Source URLs (verified):
- SBA: https://advocacy.sba.gov/2025/06/30/new-advocacy-report-shows-the-number-of-small-businesses-in-the-u-s-exceeds-36-million/
- US Chamber: https://www.uschamber.com/technology/artificial-intelligence/u-s-chambers-latest-empowering-small-business-report-shows-majority-of-businesses-in-all-50-states-are-embracing-ai
- Gartner: https://www.gartner.com/en/newsroom/press-releases/2025-08-26-gartner-predicts-40-percent-of-enterprise-apps-will-feature-task-specific-ai-agents-by-2026
- Census BTOS: https://www.census.gov/library/stories/2026/05/ai-use-businesses.html
- Intuit QuickBooks: https://quickbooks.intuit.com/r/small-business-data/april-2025-survey/
- Stanford AI Index 2026: https://hai.stanford.edu/ai-index/2026-ai-index-report
- McKinsey State of AI: https://www.mckinsey.com/capabilities/quantumblack/our-insights/the-state-of-ai

## Design direction (elevate, do not replace)

Keep the design tokens in `deck.css` (warm paper `--paper`, ink `--ink`, accents green/orange/blue/gold). Apply, via `/emil-design-eng` then `/impeccable`:
- Tighter, more deliberate type scale and vertical rhythm; reduce competing weights; one clear focal hierarchy per slide.
- Spacing/alignment discipline (consistent gutters, optical alignment, balanced negative space) — the "Intercom-clean" restraint Forum recommends.
- Subtle, tasteful slide-transition motion (respecting `prefers-reduced-motion`); no gratuitous animation (Forum: minimize animation; PDFs strip it, so the deck must read fully static too).
- A polished Team slide component consistent with the existing card system.
- Preserve print styles (one slide per page) and the keyboard/`Prev`/`Next` nav in `deck.js`.

## Constraints

- No em dashes in prose (CLAUDE.md). Use commas, colons, periods, parentheses.
- Do not invent founder URLs, titles, or facts beyond what the founders provided.
- The deck remains a single self-contained static HTML deck (no build step, no framework).
- Update the slide counter total (currently 14) and `main.md` to match the new structure.

## Verification

- Render `main.html` via the visual/Playwright tooling the design skills use; screenshot every slide at desktop and mobile widths; confirm no content clips and the 11-slide count + counter are correct.
- Confirm all source links resolve.
- Confirm print/PDF export still paginates one slide per page.
- Grep the final prose for em dashes (none allowed).

## Out of scope

- visionary.html, roi.html, platform.html and their `.md` sources (follow-up PR).
- Pricing specifics (deliberately deferred per planning docs).
- Any product/code changes outside `pitch/cobrain/`.
