import { useMemo, useState } from "react";
import { Pill } from "@cobrain/ui";
import { mockLedgerEntries } from "@cobrain/fixtures";
import type { LedgerEntry } from "@cobrain/contracts";
import { ChevronDown, FileClock, Filter, ShieldCheck } from "lucide-react";

const statusFilters = [
  "all",
  "approved",
  "edited",
  "rejected",
  "snoozed",
  "pending",
  "failed"
] as const;

type LedgerFilter = (typeof statusFilters)[number];

interface LedgerPageProps {
  onOpenLedgerEntry?: (entry: LedgerEntry) => void;
}

export function LedgerPage({ onOpenLedgerEntry }: LedgerPageProps) {
  const [filter, setFilter] = useState<LedgerFilter>("all");
  const entries = useMemo(() => {
    if (filter === "all") return mockLedgerEntries;
    return mockLedgerEntries.filter((entry) => entry.status === filter);
  }, [filter]);
  const featuredEntry = entries[0];
  const approvedCount = mockLedgerEntries.filter((entry) => entry.status === "approved" || entry.status === "executed").length;
  const editedCount = mockLedgerEntries.filter((entry) => entry.status === "edited").length;
  const rejectedCount = mockLedgerEntries.filter((entry) => entry.status === "rejected").length;

  return (
    <section className="ledger-page">
      <header className="ledger-hero">
        <span className="cb-eyebrow">Every notice, decision, and outcome - on the record</span>
        <h1>Ledger</h1>
        <p>
          A complete trail of what CoBrain saw, what it proposed, what you decided, and what happened next.
          This is the audit surface and the signal your Brain learns from.
        </p>
      </header>

      <div className="ledger-toolbar">
        <div aria-label="Ledger status filters" className="ledger-filters" role="toolbar">
          <span className="ledger-filter-icon"><Filter size={15} /></span>
          {statusFilters.map((item) => (
            <button
              aria-pressed={filter === item}
              className={filter === item ? "is-active" : ""}
              key={item}
              onClick={() => setFilter(item)}
              type="button"
            >
              {item === "all" ? "All" : titleCase(item)}
            </button>
          ))}
        </div>
        <div className="ledger-counts">
          <span>{approvedCount} approved</span>
          <span>{editedCount} edited</span>
          <span>{rejectedCount} rejected</span>
        </div>
      </div>

      <div className="ledger-activity">
        {featuredEntry ? (
          <article className="ledger-event ledger-event--expanded">
            <div className="ledger-event__top">
              <span className="ledger-event__icon"><FileClock size={17} /></span>
              <div>
                <h2>{featuredEntry.title}</h2>
                <small>Today - {new Date(featuredEntry.occurredAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} - via {featuredEntry.connector ?? "system"}</small>
              </div>
              <div className="ledger-event__status">
                <Pill tone={statusTone(featuredEntry.status)}>{featuredEntry.status}</Pill>
                <span>{featuredEntry.outcomeSummary ?? featuredEntry.redactedInputSummary}</span>
                <ChevronDown size={15} />
              </div>
            </div>
            <div className="ledger-event__steps">
              <span><strong>Noticed</strong>{featuredEntry.redactedInputSummary}</span>
              <span><strong>Proposed</strong>{featuredEntry.title}</span>
              <span><strong>Your decision</strong>{formatStage(featuredEntry.stage)} by {formatActor(featuredEntry.actor)}</span>
              <span><strong>What happened after</strong>{featuredEntry.outcomeSummary ?? "Recorded for future review."}</span>
            </div>
          </article>
        ) : null}

        {entries.slice(1).map((entry) => (
          <article className="ledger-event" key={entry.id}>
            <div className="ledger-event__top">
              <span className="ledger-event__icon"><FileClock size={17} /></span>
              <div>
                <h2>{entry.title}</h2>
                <small>{new Date(entry.occurredAt).toLocaleDateString()} - {new Date(entry.occurredAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} - via {entry.connector ?? "system"}</small>
              </div>
              <div className="ledger-event__status">
                <Pill tone={statusTone(entry.status)}>{entry.status}</Pill>
                <span>{entry.outcomeSummary ?? entry.redactedInputSummary}</span>
                <button aria-label={`Open ${entry.title}`} onClick={() => onOpenLedgerEntry?.(entry)} type="button">
                  <ChevronDown size={15} />
                </button>
              </div>
            </div>
            <div className="ledger-row__source" aria-label="Redacted source breadcrumb">
              <ShieldCheck size={14} />
              <span>{entry.breadcrumb?.safeLabel ?? "System ledger event"}</span>
              <code>{entry.breadcrumb?.sourceRefHash ?? entry.integrityHash}</code>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function formatStage(stage: LedgerEntry["stage"]) {
  return stage === "founder_decision" ? "owner decision" : stage;
}

function formatActor(actor: LedgerEntry["actor"]) {
  return actor.replace("_", " ");
}

function titleCase(value: string) {
  return value.replaceAll("_", " ");
}

function statusTone(status: LedgerEntry["status"]): "forest" | "danger" | "ochre" | "outline" {
  if (status === "approved" || status === "executed") return "forest";
  if (status === "failed" || status === "rejected") return "danger";
  if (status === "edited" || status === "snoozed" || status === "pending") return "ochre";
  return "outline";
}
