// Attio read scopes for the CRM_RECORD connector. Attio configures OAuth scopes on the app in the
// developer dashboard, but the connector still advertises the exact read surface it needs.

export const ATTIO_REQUIRED_READ_SCOPES = [
  "object_configuration:read",
  "record_permission:read",
  "list_entry:read",
  "list_configuration:read",
] as const;
