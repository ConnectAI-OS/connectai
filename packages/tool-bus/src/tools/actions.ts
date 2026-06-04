// The 2 MVP-0 write actions (approval-gated, ADR-8).
//
// Both declare `requiresApproval: true` + `renderApprovalPrompt` (enforced at
// registration) and a `vault` hint for the credential the action body
// resolves on demand (never from a model argument; never in the envelope).
// In F6 the approval gate returns AWAITING_APPROVAL for these (fail-closed),
// so the propose/execute body is not reached on the model path. F5 lands the
// connector act() body and F7 lands the ProposedAction gate + ledger append.
//
// Redaction (BINDING, .claude/rules/database.md section 4): the email/event
// BODY is a customer-communication body and must never reach the ledger.
// Each action's `persistence.input` replaces the body/description with a
// redacted sentinel BEFORE the audit stage hashes or writes it.

import { z } from "zod";
import { defineTool, type ToolMetadata } from "../registry.js";
import { stubActionExecute } from "./common.js";

export const draftAndSendEmailTool: ToolMetadata = defineTool({
  name: "draft_and_send_email",
  kind: "ACTION",
  // The owner must hold WRITE on the action capability to even propose.
  requirements: { capability: "action.write", access: "WRITE" },
  // The Gmail send credential, resolved on demand in the body via the
  // CredentialPort for the runtime-bound workspace.
  vault: { connectionRef: "gmail_oauth" },
  description:
    "Draft an email from the brain and, on owner approval, send it via Gmail. Proposing pauses for approval; nothing sends without an explicit server-side approval.",
  inputSchema: {
    to: z.array(z.string()).min(1),
    subject: z.string(),
    body: z.string(),
    inReplyToEpisodeId: z.string().optional(),
    cc: z.array(z.string()).optional(),
    bcc: z.array(z.string()).optional(),
  },
  // A1: the owner-editable surface. {subject, body} only; the recipient (`to`)
  // and cc/bcc are server-resolved/PII and merged back from the stored draft on
  // EDIT (decide.ts), never client-editable (no arbitrary-recipient send).
  editableDraft: {
    fields: [
      { key: "subject", label: "Subject", control: "text" },
      { key: "body", label: "Message", control: "textarea", multiline: true },
    ],
  },
  audit: {
    externalSystem: "gmail",
    verbInferrer: () => "SEND",
    // The provider message id is the external entity id post-send (F5/F7).
    entityIdInferrer: (output) => {
      const o = (output ?? {}) as Record<string, unknown>;
      const id = o["providerMessageId"];
      return typeof id === "string" ? id : null;
    },
  },
  persistence: {
    // The email body is a customer-communication body: redacted sentinel in
    // the ledger, never the live body. Recipients are also sensitive PII; a
    // recipient-count sentinel is kept for forensics, addresses dropped.
    input: (input) => {
      const i = (input ?? {}) as Record<string, unknown>;
      return {
        to: Array.isArray(i["to"]) ? `[REDACTED:${i["to"].length}-recipients]` : "[REDACTED]",
        subject: "[REDACTED:subject]",
        body: "[REDACTED:body]",
        cc: i["cc"] ? "[REDACTED]" : undefined,
        bcc: i["bcc"] ? "[REDACTED]" : undefined,
        inReplyToEpisodeId: i["inReplyToEpisodeId"] ?? null,
      };
    },
  },
  requiresApproval: true,
  renderApprovalPrompt: (input) => {
    const i = (input ?? {}) as Record<string, unknown>;
    const recipients = Array.isArray(i["to"]) ? i["to"].length : 0;
    return {
      summary: `Send email to ${recipients} recipient(s)`,
      details: `Subject: ${typeof i["subject"] === "string" ? i["subject"] : "(none)"}`,
    };
  },
  execute: stubActionExecute("draft_and_send_email"),
});

export const createOrUpdateCalendarEventTool: ToolMetadata = defineTool({
  name: "create_or_update_calendar_event",
  kind: "ACTION",
  requirements: { capability: "action.write", access: "WRITE" },
  vault: { connectionRef: "google_calendar_oauth" },
  description:
    "Draft a Google Calendar event create-or-update and, on owner approval, write it via the Calendar API. Proposing pauses for approval; nothing writes without an explicit server-side approval.",
  inputSchema: {
    operation: z.enum(["CREATE", "UPDATE"]),
    eventId: z.string().optional(),
    title: z.string(),
    startTime: z.string(),
    endTime: z.string(),
    attendees: z.array(z.string()).optional(),
    description: z.string().optional(),
    location: z.string().optional(),
  },
  // A1: the owner-editable surface. attendees (PII addresses), eventId and
  // location stay server-composed and are merged back from the stored draft on
  // EDIT (decide.ts), never client-editable.
  editableDraft: {
    fields: [
      {
        key: "operation",
        label: "Operation",
        control: "enum",
        enumOptions: ["CREATE", "UPDATE"],
      },
      { key: "title", label: "Title", control: "text" },
      { key: "startTime", label: "Start", control: "datetime" },
      { key: "endTime", label: "End", control: "datetime" },
      {
        key: "description",
        label: "Description",
        control: "textarea",
        multiline: true,
      },
    ],
  },
  audit: {
    externalSystem: "google_calendar",
    verbInferrer: (input) => {
      const op = (input as { operation?: unknown } | null)?.operation;
      return op === "UPDATE" ? "UPDATE" : "CREATE";
    },
    entityIdInferrer: (output) => {
      const o = (output ?? {}) as Record<string, unknown>;
      const id = o["providerEventId"];
      return typeof id === "string" ? id : null;
    },
  },
  persistence: {
    // The event description/notes body is a comms body: redacted sentinel.
    // Attendee addresses are PII; keep a count sentinel only.
    input: (input) => {
      const i = (input ?? {}) as Record<string, unknown>;
      return {
        operation: i["operation"] ?? null,
        eventId: i["eventId"] ?? null,
        title: "[REDACTED:title]",
        startTime: i["startTime"] ?? null,
        endTime: i["endTime"] ?? null,
        attendees: Array.isArray(i["attendees"])
          ? `[REDACTED:${i["attendees"].length}-attendees]`
          : undefined,
        description: i["description"] ? "[REDACTED:description]" : undefined,
        location: i["location"] ? "[REDACTED:location]" : undefined,
      };
    },
  },
  requiresApproval: true,
  renderApprovalPrompt: (input) => {
    const i = (input ?? {}) as Record<string, unknown>;
    const op = typeof i["operation"] === "string" ? i["operation"] : "CREATE";
    return {
      summary: `${op} calendar event`,
      details: `When: ${typeof i["startTime"] === "string" ? i["startTime"] : "(unset)"} to ${
        typeof i["endTime"] === "string" ? i["endTime"] : "(unset)"
      }`,
    };
  },
  execute: stubActionExecute("create_or_update_calendar_event"),
});

export const ACTION_TOOLS: readonly ToolMetadata[] = [
  draftAndSendEmailTool,
  createOrUpdateCalendarEventTool,
];
