/**
 * ProviderLogo (@connectai/ui): the brand mark for a connectable provider, shown in the 42px
 * `.ic` tile on the Connections surface in BOTH apps (the self-host console and the SaaS web
 * app), so the two stay visually identical from one source of truth.
 *
 * Most providers render their official brand SVG (vendored under ./assets/providers and inlined
 * into providerMarks.ts, drawn via a data-URI <img> so the mark keeps its own colors independent
 * of light/dark, and so it needs no asset pipeline: it works in both Vite builds AND under
 * vitest). Providers without a vendored official mark fall back to a tasteful brand-color
 * monogram (the provider initial in the brand color), so coverage is complete.
 *
 * The mark sits on a constant light chip (see `.provider-logo` in app-kit.css) so dark brand
 * marks (GitHub, Notion, Linear) stay legible on a dark card. The tile is decorative: the
 * provider name is always shown as adjacent text, so the logo is aria-hidden.
 *
 * Keyed on the hyphen `slug` both apps' PROVIDERS arrays already share (gmail, google-calendar,
 * slack, ...). No em dashes (CLAUDE.md).
 */

import { PROVIDER_MARKS } from "./providerMarks";

/**
 * slug -> brand color for the monogram fallback (providers without a vendored official mark).
 * The initial is drawn in this color on the same light chip, so every tile reads as a branded
 * badge rather than a generic glyph.
 */
const FALLBACK_BRAND: Record<string, string> = {
  // Attio has no official mark in the brand-SVG catalogs; Paperclip is an internal connector
  // (no third-party brand). Both render a brand-color monogram. Every other provider has a
  // vendored official mark in PROVIDER_MARKS above.
  attio: "#1A1A1A",
  paperclip: "#64748B",
};

/** Inline an SVG string as a data URI suitable for an <img src> (no asset pipeline needed). */
function svgDataUri(svg: string): string {
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

export interface ProviderLogoProps {
  /** The provider slug both apps share (e.g. "gmail", "google-calendar", "slack"). */
  slug: string;
  /** The provider display label, used for the monogram initial. */
  label?: string;
  /** Rendered mark size in px (the chip itself fills the host `.ic` tile). Default 22. */
  size?: number;
}

/** Render a provider's brand mark (official SVG when vendored, else a brand-color monogram). */
export default function ProviderLogo({ slug, label, size = 22 }: ProviderLogoProps) {
  const mark = PROVIDER_MARKS[slug];
  if (mark) {
    return (
      <span className="provider-logo" aria-hidden="true">
        <img
          src={svgDataUri(mark)}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          data-provider={slug}
        />
      </span>
    );
  }
  const initial = (label ?? slug).trim().charAt(0).toUpperCase() || "?";
  const color = FALLBACK_BRAND[slug] ?? "var(--fg)";
  return (
    <span className="provider-logo provider-logo--mono" aria-hidden="true" data-provider={slug}>
      <span className="provider-logo__initial" style={{ color }}>
        {initial}
      </span>
    </span>
  );
}
