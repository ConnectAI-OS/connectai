// A1: registration guards for the per-action editable-draft descriptor.
//
// The editable surface a tool declares (`editableDraft`) must be a strict,
// PII-free subset of its `inputSchema`. These guards fail CLOSED at
// registration so the surface can never drift from the schema or leak a
// recipient/address field (database.md). They also assert the two real MVP-0
// action tools register cleanly with their declared editable surfaces.

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  __resetRegistryForTests,
  registerTool,
  registerActionTools,
  getToolMetadata,
  EditableFieldNotInSchemaError,
  ForbiddenEditableFieldError,
  MissingEnumOptionsError,
  type ToolMetadata,
  type EditableDraftDescriptor,
} from "../src/index.js";

afterEach(() => {
  __resetRegistryForTests();
});

/** A minimal registerable ACTION tool with a configurable editable surface. */
function actionToolWith(
  inputSchema: Record<string, z.ZodTypeAny>,
  editableDraft: EditableDraftDescriptor,
): ToolMetadata {
  return {
    name: "test_action",
    kind: "ACTION",
    description: "test",
    inputSchema,
    editableDraft,
    audit: {
      externalSystem: null,
      verbInferrer: () => "INVOKE",
      entityIdInferrer: () => null,
    },
    requiresApproval: false,
  };
}

describe("editableDraft registration guards", () => {
  it("rejects an editable key that is not in inputSchema", () => {
    expect(() =>
      registerTool(
        actionToolWith(
          { subject: z.string(), body: z.string() },
          { fields: [{ key: "phantom", label: "Phantom", control: "text" }] },
        ),
      ),
    ).toThrow(EditableFieldNotInSchemaError);
  });

  it("rejects a PII / recipient editable key (to)", () => {
    expect(() =>
      registerTool(
        actionToolWith(
          { to: z.array(z.string()), body: z.string() },
          { fields: [{ key: "to", label: "To", control: "text" }] },
        ),
      ),
    ).toThrow(ForbiddenEditableFieldError);
  });

  it("rejects a PII editable key (attendees)", () => {
    expect(() =>
      registerTool(
        actionToolWith(
          { attendees: z.array(z.string()), title: z.string() },
          { fields: [{ key: "attendees", label: "Attendees", control: "text" }] },
        ),
      ),
    ).toThrow(ForbiddenEditableFieldError);
  });

  it("rejects PII variants case-insensitively (review-82: toEmail, participants)", () => {
    expect(() =>
      registerTool(
        actionToolWith(
          { toEmail: z.string(), body: z.string() },
          { fields: [{ key: "toEmail", label: "To", control: "text" }] },
        ),
      ),
    ).toThrow(ForbiddenEditableFieldError);
    __resetRegistryForTests();
    expect(() =>
      registerTool(
        actionToolWith(
          { participants: z.array(z.string()), title: z.string() },
          { fields: [{ key: "participants", label: "Participants", control: "text" }] },
        ),
      ),
    ).toThrow(ForbiddenEditableFieldError);
  });

  it("rejects an enum field with no enumOptions", () => {
    expect(() =>
      registerTool(
        actionToolWith(
          { operation: z.enum(["CREATE", "UPDATE"]) },
          { fields: [{ key: "operation", label: "Operation", control: "enum" }] },
        ),
      ),
    ).toThrow(MissingEnumOptionsError);
  });

  it("accepts a valid subset surface", () => {
    expect(() =>
      registerTool(
        actionToolWith(
          { subject: z.string(), body: z.string(), to: z.array(z.string()) },
          {
            fields: [
              { key: "subject", label: "Subject", control: "text" },
              { key: "body", label: "Message", control: "textarea", multiline: true },
            ],
          },
        ),
      ),
    ).not.toThrow();
  });
});

describe("the real MVP-0 action tools declare a valid editable surface", () => {
  it("registers and exposes editableDraft for email + calendar", () => {
    registerActionTools();

    const email = getToolMetadata("draft_and_send_email");
    expect(email?.editableDraft?.fields.map((f) => f.key)).toEqual([
      "subject",
      "body",
    ]);

    const calendar = getToolMetadata("create_or_update_calendar_event");
    expect(calendar?.editableDraft?.fields.map((f) => f.key)).toEqual([
      "operation",
      "title",
      "startTime",
      "endTime",
      "description",
    ]);
    // The PII / server-composed fields are NOT in the editable surface.
    const calKeys = new Set(calendar?.editableDraft?.fields.map((f) => f.key));
    expect(calKeys.has("attendees")).toBe(false);
    expect(calKeys.has("location")).toBe(false);
    expect(calKeys.has("eventId")).toBe(false);
  });
});
