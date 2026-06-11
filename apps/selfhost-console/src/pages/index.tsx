/**
 * The S6 placeholder operator pages. Each is a thin wrapper over PlaceholderPage
 * naming its section. Later stages replace these:
 *   - SetupPage   -> the first-run wizard (S7, TASK-8)
 *   - HealthPage  -> the component health dashboard (S8, TASK-10)
 *   - ConnectionsPage -> the connect-everything flow (S8, TASK-9)
 *   - AskPage     -> the Ask query bar on operator inference (S8, TASK-11)
 *   - SettingsPage -> day-2 config editing (TASK-21)
 *
 * No em dashes (CLAUDE.md).
 */

import PlaceholderPage from "@/pages/PlaceholderPage";

export function SetupPage() {
  return (
    <PlaceholderPage
      section="Operate"
      title="Setup"
      description="The guided first-run wizard (auth, inference, vault, connectors, base config) lands here in a later stage."
    />
  );
}

export function HealthPage() {
  return (
    <PlaceholderPage
      section="Operate"
      title="Health"
      description="Live component health (database, migrations, vault, inference, connectors) lands here in a later stage."
    />
  );
}

export function ConnectionsPage() {
  return (
    <PlaceholderPage
      section="Operate"
      title="Connections"
      description="The per-connector connect-and-verify flow (redirect URL, credentials, red/green check, first sync) lands here in a later stage."
    />
  );
}

export function AskPage() {
  return (
    <PlaceholderPage
      section="Operate"
      title="Ask"
      description="The Ask query bar, answering against your brain on your own inference, lands here in a later stage."
    />
  );
}

export function SettingsPage() {
  return (
    <PlaceholderPage
      section="Admin"
      title="Settings"
      description="Day-2 configuration editing lands here in a later stage."
    />
  );
}
