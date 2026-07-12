import launchOs from "./blog/2026-06-25-connectai-self-improving-company-os.md?raw";
import queryableCompany from "./blog/2026-06-26-why-your-company-should-be-queryable.md?raw";
import existingTools from "./blog/2026-06-27-why-connectai-starts-with-tools-you-use.md?raw";
import approvals from "./blog/2026-06-28-why-approvals-beat-autopilot.md?raw";
import companyBrain from "./blog/2026-06-29-why-the-company-brain-is-the-durable-asset.md?raw";
import citations from "./blog/2026-06-30-why-citations-freshness-and-coverage-matter.md?raw";
import editLearning from "./blog/2026-07-01-why-edit-driven-learning-is-the-moat.md?raw";
import ownerHours from "./blog/2026-07-02-why-owner-hours-are-the-real-metric.md?raw";
import readOnlyMcpServer from "./blog/2026-07-03-what-is-a-read-only-mcp-server.md?raw";
import selfHostCompanyBrain from "./blog/2026-07-04-how-to-self-host-a-company-brain.md?raw";
import approvalWorkflowChecklist from "./blog/2026-07-05-ai-approval-workflow-checklist.md?raw";

export type BlogPost = {
  slug: string;
  title: string;
  seoTitle: string;
  date: string;
  excerpt: string;
  metaDescription: string;
  primaryKeyword: string;
  tags: string[];
  cta: string;
  content: string;
  readingMinutes: number;
};

type Frontmatter = Record<string, string | string[]>;

const rawPosts = [
  launchOs,
  queryableCompany,
  existingTools,
  approvals,
  companyBrain,
  citations,
  editLearning,
  ownerHours,
  readOnlyMcpServer,
  selfHostCompanyBrain,
  approvalWorkflowChecklist,
];

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parsePost(markdown: string): BlogPost {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) {
    throw new Error("Blog post is missing frontmatter");
  }

  const frontmatter: Frontmatter = {};
  const lines = match[1].split("\n");
  let currentListKey: string | null = null;

  for (const line of lines) {
    const listMatch = line.match(/^\s+-\s+(.+)$/);
    if (listMatch && currentListKey) {
      const current = frontmatter[currentListKey];
      frontmatter[currentListKey] = Array.isArray(current)
        ? [...current, unquote(listMatch[1])]
        : [unquote(listMatch[1])];
      continue;
    }

    const keyValue = line.match(/^([a-zA-Z_]+):\s*(.*)$/);
    if (!keyValue) continue;

    const [, key, value] = keyValue;
    if (value.trim().length === 0) {
      frontmatter[key] = [];
      currentListKey = key;
    } else {
      frontmatter[key] = unquote(value);
      currentListKey = null;
    }
  }

  const content = match[2].trim();
  const wordCount = content.split(/\s+/).filter(Boolean).length;

  return {
    slug: String(frontmatter.slug),
    title: String(frontmatter.title),
    seoTitle: String(frontmatter.seo_title),
    date: String(frontmatter.date),
    excerpt: String(frontmatter.excerpt),
    metaDescription: String(frontmatter.meta_description),
    primaryKeyword: String(frontmatter.primary_keyword),
    tags: Array.isArray(frontmatter.tags) ? frontmatter.tags : [],
    cta: String(frontmatter.cta),
    content,
    readingMinutes: Math.max(1, Math.round(wordCount / 220)),
  };
}

export const blogPosts: BlogPost[] = rawPosts
  .map(parsePost)
  .sort((a, b) => a.date.localeCompare(b.date));

export function getBlogPost(slug: string | undefined): BlogPost | undefined {
  if (!slug) return undefined;
  return blogPosts.find((post) => post.slug === slug);
}
