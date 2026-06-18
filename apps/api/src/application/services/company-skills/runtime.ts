import {
  CompanySkillRevisionStatus,
  type PrismaClient,
} from "@connectai/database";

const ACTIVE_STATUS = CompanySkillRevisionStatus.active;
const MAX_INSTRUCTIONS_PER_CHANNEL = 8;
const MAX_INSTRUCTION_LENGTH = 600;

type AnyRecord = Record<string, unknown>;

export interface QueryRouterSkillRuntimeConfig {
  readonly classifierSystemAppend: string;
  readonly composeSystemAppend: string;
}

export interface EngineeringAgentSkillRuntimeOverlay {
  readonly slug: string;
  readonly displayName: string;
  readonly revisionNumber: number;
  readonly contractRef: string;
  readonly requiredImplementationSkill: string | null;
  readonly reviewMustReachZeroFindings: boolean;
  readonly testsAndCiMustBeGreen: boolean;
  readonly humanMergeRequired: boolean;
}

export interface EngineeringAgentSkillRuntimeConfig {
  readonly overlays: readonly EngineeringAgentSkillRuntimeOverlay[];
}

interface QueryRouterOverlay {
  readonly classifierInstructions: readonly string[];
  readonly composeInstructions: readonly string[];
}

interface EngineeringAgentOverlay {
  readonly contractRef: string;
  readonly requiredImplementationSkill: string | null;
  readonly reviewMustReachZeroFindings: boolean;
  readonly testsAndCiMustBeGreen: boolean;
  readonly humanMergeRequired: boolean;
}

function isRecord(value: unknown): value is AnyRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeOptionalString(
  value: unknown,
  maxLength = MAX_INSTRUCTION_LENGTH,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLength);
}

function normalizeInstructionList(value: unknown): string[] {
  const raw = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
  const normalized: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    normalized.push(trimmed.slice(0, MAX_INSTRUCTION_LENGTH));
    if (normalized.length >= MAX_INSTRUCTIONS_PER_CHANNEL) break;
  }
  return normalized;
}

function parseQueryRouterOverlay(manifest: unknown): QueryRouterOverlay | null {
  if (!isRecord(manifest)) return null;
  const queryRouter = manifest["queryRouter"];
  if (!isRecord(queryRouter)) return null;

  const classifierInstructions = normalizeInstructionList(
    queryRouter["classifierInstructions"],
  );
  const composeInstructions = normalizeInstructionList(
    queryRouter["composeInstructions"],
  );

  if (classifierInstructions.length === 0 && composeInstructions.length === 0) {
    return null;
  }

  return {
    classifierInstructions,
    composeInstructions,
  };
}

function readBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function parseEngineeringAgentOverlay(manifest: unknown): EngineeringAgentOverlay | null {
  if (!isRecord(manifest)) return null;

  const kind = normalizeOptionalString(manifest["kind"], 120);
  if (kind === "engineering-workflow") {
    const issueContract = isRecord(manifest["issueContract"])
      ? manifest["issueContract"]
      : null;
    const executionContract = isRecord(manifest["executionContract"])
      ? manifest["executionContract"]
      : null;
    const contractRef = normalizeOptionalString(issueContract?.["referenceDoc"], 240);
    if (!contractRef) return null;
    return {
      contractRef,
      requiredImplementationSkill: normalizeOptionalString(
        executionContract?.["requiredImplementationSkill"],
        120,
      ),
      reviewMustReachZeroFindings: readBoolean(
        executionContract?.["requireZeroFindingsReview"],
      ),
      testsAndCiMustBeGreen: readBoolean(
        executionContract?.["requireGreenCiBeforeDone"],
      ),
      humanMergeRequired: readBoolean(
        executionContract?.["requireHumanMergeHandoff"],
      ),
    };
  }

  if (kind !== "engineering-agent") return null;

  const runtime = isRecord(manifest["runtime"]) ? manifest["runtime"] : null;
  if (!runtime) return null;
  const resolutionKind =
    normalizeOptionalString(runtime["kind"], 120) ??
    normalizeOptionalString(runtime["resolution"], 120);
  if (resolutionKind !== "factory-contract-ref") return null;

  const contractRef =
    normalizeOptionalString(runtime["contractRef"], 240) ??
    normalizeOptionalString(runtime["referenceDoc"], 240);
  if (!contractRef) return null;

  return {
    contractRef,
    requiredImplementationSkill: normalizeOptionalString(
      runtime["requiredImplementationSkill"],
      120,
    ),
    reviewMustReachZeroFindings: readBoolean(
      runtime["reviewMustReachZeroFindings"],
    ),
    testsAndCiMustBeGreen: readBoolean(runtime["testsAndCiMustBeGreen"]),
    humanMergeRequired: readBoolean(runtime["humanMergeRequired"]),
  };
}

function formatSkillInstructions(
  scope: "classifier" | "compose",
  overlays: readonly {
    readonly slug: string;
    readonly revisionNumber: number;
    readonly instructions: readonly string[];
  }[],
): string {
  if (overlays.length === 0) return "";
  const header =
    scope === "classifier"
      ? "ACTIVE COMPANY SKILL ROUTING OVERLAYS:"
      : "ACTIVE COMPANY SKILL ANSWER OVERLAYS:";
  const lines = overlays.flatMap((overlay) =>
    overlay.instructions.map(
      (instruction) =>
        `- ${overlay.slug}@r${overlay.revisionNumber}: ${instruction}`,
    ),
  );
  return `\n\n${header}\n${lines.join("\n")}`;
}

export async function loadActiveQueryRouterSkillConfig(
  workspaceId: string,
  prisma: PrismaClient,
): Promise<QueryRouterSkillRuntimeConfig> {
  const activeSkills = await prisma.companySkill.findMany({
    where: {
      workspaceId,
      activeRevisionId: { not: null },
      activeRevision: {
        is: { status: ACTIVE_STATUS },
      },
    },
    select: {
      slug: true,
      activeRevision: {
        select: {
          revisionNumber: true,
          manifest: true,
        },
      },
    },
    orderBy: { slug: "asc" },
  });

  const classifierOverlays: {
    slug: string;
    revisionNumber: number;
    instructions: readonly string[];
  }[] = [];
  const composeOverlays: {
    slug: string;
    revisionNumber: number;
    instructions: readonly string[];
  }[] = [];

  for (const skill of activeSkills) {
    const revision = skill.activeRevision;
    if (!revision) continue;
    const overlay = parseQueryRouterOverlay(revision.manifest);
    if (!overlay) continue;
    if (overlay.classifierInstructions.length > 0) {
      classifierOverlays.push({
        slug: skill.slug,
        revisionNumber: revision.revisionNumber,
        instructions: overlay.classifierInstructions,
      });
    }
    if (overlay.composeInstructions.length > 0) {
      composeOverlays.push({
        slug: skill.slug,
        revisionNumber: revision.revisionNumber,
        instructions: overlay.composeInstructions,
      });
    }
  }

  return {
    classifierSystemAppend: formatSkillInstructions(
      "classifier",
      classifierOverlays,
    ),
    composeSystemAppend: formatSkillInstructions("compose", composeOverlays),
  };
}

export async function loadActiveEngineeringAgentSkillConfig(
  workspaceId: string,
  prisma: PrismaClient,
): Promise<EngineeringAgentSkillRuntimeConfig> {
  const activeSkills = await prisma.companySkill.findMany({
    where: {
      workspaceId,
      activeRevisionId: { not: null },
      activeRevision: {
        is: { status: ACTIVE_STATUS },
      },
    },
    select: {
      slug: true,
      displayName: true,
      activeRevision: {
        select: {
          revisionNumber: true,
          manifest: true,
        },
      },
    },
    orderBy: { slug: "asc" },
  });

  const overlays: EngineeringAgentSkillRuntimeOverlay[] = [];
  for (const skill of activeSkills) {
    const revision = skill.activeRevision;
    if (!revision) continue;
    const overlay = parseEngineeringAgentOverlay(revision.manifest);
    if (!overlay) continue;
    overlays.push({
      slug: skill.slug,
      displayName: skill.displayName,
      revisionNumber: revision.revisionNumber,
      contractRef: overlay.contractRef,
      requiredImplementationSkill: overlay.requiredImplementationSkill,
      reviewMustReachZeroFindings: overlay.reviewMustReachZeroFindings,
      testsAndCiMustBeGreen: overlay.testsAndCiMustBeGreen,
      humanMergeRequired: overlay.humanMergeRequired,
    });
  }

  return { overlays };
}
