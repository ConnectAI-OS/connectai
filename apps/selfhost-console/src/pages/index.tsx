/**
 * The console operator pages barrel. The S8 operator surfaces are now real:
 *   - HealthPage  -> the component health dashboard (S8, TASK-10)
 *   - ConnectionsPage -> the connect-everything flow (S8, TASK-9)
 *   - AskPage     -> the Ask query bar on operator inference (S8, TASK-11)
 *   - SettingsPage -> day-2 config editing (placeholder until TASK-21 / S9)
 *
 * Setup is no longer a placeholder: it is the real first-run wizard
 * (features/setup/SetupWizard, S7 / TASK-8), routed publicly in App.tsx.
 *
 * No em dashes (CLAUDE.md).
 */

import PlaceholderPage from "@/pages/PlaceholderPage";

export { default as HealthPage } from "@/features/health/HealthPage";
export { default as ConnectionsPage } from "@/features/connections/ConnectionsPage";
export { default as AskPage } from "@/features/ask/AskPage";

export function SettingsPage() {
  return (
    <PlaceholderPage
      section="Admin"
      title="Settings"
      description="Day-2 configuration editing lands here in a later stage."
    />
  );
}
