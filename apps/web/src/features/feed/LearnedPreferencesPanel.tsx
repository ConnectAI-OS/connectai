/**
 * LearnedPreferencesPanel (CON-29): the owner-facing "what ConnectAI has learned"
 * surface at the top of the take-action feed.
 *
 * Reads GET /insights/learned-preferences (the projection over the CON-4 edit
 * learning loop's PREFERENCE facts). It renders ONLY when at least one preference
 * has been learned, so a brand-new account sees nothing until its first edit is
 * captured. Each row is the plain-language preference the brain captured; the head
 * notes the most recent edit ConnectAI learned from. This is the durable companion
 * to the per-card "Learned from your edit" chip: the chip says "this draft already
 * shifted", the panel says "here is everything I have learned, and you are in
 * control".
 *
 * PRIVACY: renders DERIVED preference statements + labels only (the API never
 * sends a raw body; the signature value is intentionally not rendered here). No em
 * dashes (CLAUDE.md).
 */

import { useState } from "react";

import { Icon } from "@/components/icons";
import { useAsync } from "@/hooks/useAsync";
import { listLearnedPreferences } from "@/services/generated/api-client";

function learnedAgo(iso: string | null): string | null {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  const mins = Math.max(1, Math.round((Date.now() - then) / 60000));
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  return `${Math.round(hrs / 24)} d ago`;
}

export default function LearnedPreferencesPanel() {
  const learned = useAsync((signal) => listLearnedPreferences({ signal }), []);
  const [open, setOpen] = useState(true);

  const preferences = learned.data?.preferences ?? [];
  const lastEdit = learned.data?.lastEdit ?? null;

  // Stay invisible until the brain has actually learned something. No loading
  // skeleton: this panel is supplementary to the feed, not a primary surface.
  if (learned.loading || preferences.length === 0) return null;

  const ago = learnedAgo(lastEdit?.learnedAt ?? null);

  return (
    <section className="learned-panel" data-testid="learned-preferences">
      <button
        type="button"
        className="learned-panel-head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        data-testid="learned-preferences-toggle"
      >
        <span className="learned-panel-title">
          <Icon name="check" size={14} />
          Learned from your edits
        </span>
        <span className="learned-panel-meta">
          {preferences.length} preference{preferences.length === 1 ? "" : "s"}
          {ago ? ` · last learned ${ago}` : ""}
        </span>
      </button>

      {open ? (
        <div className="learned-panel-body">
          {lastEdit?.shorter ? (
            <p className="learned-panel-note" data-testid="learned-last-edit-note">
              Your last edit was shorter, so your next drafts start tighter.
            </p>
          ) : null}
          <ul className="learned-list">
            {preferences.map((p) => (
              <li key={p.key} className="learned-row" data-testid={`learned-pref-${p.key}`}>
                <span className="learned-row-label">{p.label}</span>
                <span className="learned-row-statement">{p.statement}</span>
              </li>
            ))}
          </ul>
          <p className="learned-panel-foot">
            ConnectAI learns these from the edits you approve. Edit any draft and the next one shifts to match.
          </p>
        </div>
      ) : null}
    </section>
  );
}
