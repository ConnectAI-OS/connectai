/**
 * The console operator pages barrel. The operator surfaces are now real:
 *   - HealthPage  -> the component health dashboard (S8, TASK-10)
 *   - ConnectionsPage -> the connect-everything flow (S8, TASK-9)
 *   - AskPage     -> the Ask query bar on operator inference (S8, TASK-11)
 *   - AgentTokensPage -> mint/list/revoke read-only agent tokens for POST /mcp (S11, TASK-2)
 *   - SettingsPage -> day-2 config editing (S9, TASK-21): the change-password runtime
 *     surface + the read-only env-pinned config note ("config is not write-once").
 *   - LicensePage -> self-host license import + entitlement state (CON-34 / CON-53):
 *     paste/upload a signed offline license, see the status banner + limits-vs-usage.
 *
 * Setup is no longer a placeholder: it is the real first-run wizard
 * (features/setup/SetupWizard, S7 / TASK-8), routed publicly in App.tsx.
 *
 * No em dashes (CLAUDE.md).
 */

export { default as HealthPage } from "@/features/health/HealthPage";
export { default as ConnectionsPage } from "@/features/connections/ConnectionsPage";
export { default as AskPage } from "@/features/ask/AskPage";
export { default as AgentTokensPage } from "@/features/agents/AgentTokensPage";
export { default as SettingsPage } from "@/features/settings/SettingsPage";
export { default as LicensePage } from "@/features/license/LicensePage";
