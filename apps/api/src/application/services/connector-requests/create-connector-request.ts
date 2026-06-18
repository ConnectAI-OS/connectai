import { Prisma, type PrismaClient } from "@connectai/database";

export type ConnectorRequestSourceInput =
  | "marketing"
  | "saas_connections"
  | "selfhost_connections";

export type ConnectorRequestDeploymentModeInput = "saas" | "selfhost" | undefined;

export type ConnectorRequestAccessModeInput = "read_only" | "read_write";

export type CreateConnectorRequestInput = {
  toolName: string;
  officialUrl: string;
  workEmail: string;
  primaryJobToBeDone: string;
  requestedAccessMode: ConnectorRequestAccessModeInput;
  source: ConnectorRequestSourceInput;
  deploymentMode?: ConnectorRequestDeploymentModeInput;
  exampleTaskOrQuestion?: string;
  documentationUrl?: string;
  urgency?: string;
  existingWorkaround?: string;
  selfHostReplyContext?: string;
};

export type CreateConnectorRequestResult = {
  requestId: string;
  dedupeState: "unique" | "duplicate";
};

type NormalizedConnectorRequest = {
  providerSlug: string;
  displayName: string;
  providerUrl: string;
  source: "MARKETING" | "SAAS_CONNECTIONS" | "SELFHOST_CONNECTIONS";
  deploymentMode: "UNKNOWN" | "SAAS" | "SELFHOST";
  requestedAccessMode: "READ_ONLY" | "READ_WRITE";
  workEmail: string;
  useCaseSummary: string;
  exampleTaskOrQuestion: string | null;
  documentationUrl: string | null;
  urgency: string | null;
  existingWorkaround: string | null;
  selfHostReplyContext: string | null;
  dedupeKey: string;
};

type ValidationIssue = {
  path: string;
  message: string;
};

const SECRET_LIKE_PATTERNS: RegExp[] = [
  /\b(api[_-]?key|token|secret|password|passwd|client[_-]?secret)\b/i,
  /sk-[A-Za-z0-9_-]{16,}/,
  /gh[pousr]_[A-Za-z0-9_]{16,}/,
  /-----BEGIN [A-Z ]+ PRIVATE KEY-----/,
];

const URL_SECRET_MESSAGE =
  "Remove query strings, fragments, embedded credentials, or secret material from URLs before submitting.";

function collapseWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function normalizeUrl(value: string): string {
  const url = new URL(value.trim());
  if (url.protocol !== "https:") {
    throw new Error("Enter the official website for this tool.");
  }
  if ((url.pathname === "/" || url.pathname === "") && !url.search && !url.hash) {
    return url.origin;
  }
  return url.toString();
}

function normalizeOptionalText(value: string | undefined): string | null {
  if (!value) return null;
  const normalized = collapseWhitespace(value);
  return normalized.length > 0 ? normalized : null;
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function toProviderSlug(displayName: string): string {
  return displayName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

function normalizeSource(source: ConnectorRequestSourceInput): NormalizedConnectorRequest["source"] {
  switch (source) {
    case "marketing":
      return "MARKETING";
    case "saas_connections":
      return "SAAS_CONNECTIONS";
    case "selfhost_connections":
      return "SELFHOST_CONNECTIONS";
  }
}

function inferDeploymentMode(
  source: ConnectorRequestSourceInput,
  requested: ConnectorRequestDeploymentModeInput,
): NormalizedConnectorRequest["deploymentMode"] {
  if (requested === "saas") return "SAAS";
  if (requested === "selfhost") return "SELFHOST";
  if (source === "saas_connections") return "SAAS";
  if (source === "selfhost_connections") return "SELFHOST";
  return "UNKNOWN";
}

function normalizeAccessMode(
  requestedAccessMode: ConnectorRequestAccessModeInput,
): NormalizedConnectorRequest["requestedAccessMode"] {
  return requestedAccessMode === "read_write" ? "READ_WRITE" : "READ_ONLY";
}

export function validateConnectorRequestSecrets(input: CreateConnectorRequestInput): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const fields: Array<[path: string, value: string | undefined]> = [
    ["primaryJobToBeDone", input.primaryJobToBeDone],
    ["exampleTaskOrQuestion", input.exampleTaskOrQuestion],
    ["existingWorkaround", input.existingWorkaround],
    ["selfHostReplyContext", input.selfHostReplyContext],
  ];

  for (const [path, value] of fields) {
    if (!value) continue;
    const normalized = value.trim();
    if (!normalized) continue;
    if (SECRET_LIKE_PATTERNS.some((pattern) => pattern.test(normalized))) {
      issues.push({
        path,
        message: "Remove tokens, passwords, secrets, or private credential material before submitting.",
      });
    }
  }

  const urlFields: Array<[path: string, value: string | undefined]> = [
    ["officialUrl", input.officialUrl],
    ["documentationUrl", input.documentationUrl],
  ];

  for (const [path, value] of urlFields) {
    if (!value) continue;
    const normalized = value.trim();
    if (!normalized) continue;
    if (SECRET_LIKE_PATTERNS.some((pattern) => pattern.test(normalized))) {
      issues.push({ path, message: URL_SECRET_MESSAGE });
      continue;
    }

    try {
      const url = new URL(normalized);
      if (url.username || url.password || url.search || url.hash) {
        issues.push({ path, message: URL_SECRET_MESSAGE });
      }
    } catch {
      // Route schema owns URL syntax validation.
    }
  }

  return issues;
}

export function normalizeConnectorRequest(input: CreateConnectorRequestInput): NormalizedConnectorRequest {
  const displayName = collapseWhitespace(input.toolName);
  const providerSlug = toProviderSlug(displayName);
  const deploymentMode = inferDeploymentMode(input.source, input.deploymentMode);
  const dedupeKey = `${providerSlug}:${deploymentMode.toLowerCase()}`;

  return {
    providerSlug,
    displayName,
    providerUrl: normalizeUrl(input.officialUrl),
    source: normalizeSource(input.source),
    deploymentMode,
    requestedAccessMode: normalizeAccessMode(input.requestedAccessMode),
    workEmail: normalizeEmail(input.workEmail),
    useCaseSummary: collapseWhitespace(input.primaryJobToBeDone),
    exampleTaskOrQuestion: normalizeOptionalText(input.exampleTaskOrQuestion),
    documentationUrl: input.documentationUrl ? normalizeUrl(input.documentationUrl) : null,
    urgency: normalizeOptionalText(input.urgency),
    existingWorkaround: normalizeOptionalText(input.existingWorkaround),
    selfHostReplyContext: normalizeOptionalText(input.selfHostReplyContext),
    dedupeKey,
  };
}

export async function createConnectorRequest(
  prisma: PrismaClient,
  input: CreateConnectorRequestInput,
): Promise<CreateConnectorRequestResult> {
  const normalized = normalizeConnectorRequest(input);

  const existing = await prisma.connectorRequest.findUnique({
    where: { dedupeKey: normalized.dedupeKey },
    select: { id: true },
  });
  if (existing) {
    return { requestId: existing.id, dedupeState: "duplicate" };
  }

  try {
    const created = await prisma.connectorRequest.create({
      data: normalized,
      select: { id: true },
    });
    return { requestId: created.id, dedupeState: "unique" };
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      const duplicate = await prisma.connectorRequest.findUniqueOrThrow({
        where: { dedupeKey: normalized.dedupeKey },
        select: { id: true },
      });
      return { requestId: duplicate.id, dedupeState: "duplicate" };
    }
    throw error;
  }
}
