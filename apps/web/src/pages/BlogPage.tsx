import { useEffect } from "react";
import { Link, useParams } from "react-router-dom";

import connectaiMark from "@/assets/connectai-mark.svg";
import { blogPosts, getBlogPost } from "@/content/blogPosts";
import type { BlogPost } from "@/content/blogPosts";
import { readStoredMode } from "@/context/ThemeModeContext";
import { usePublicGetStartedPath } from "@/features/auth/getStartedPath";

type MarkdownBlock =
  | { type: "heading"; level: 2 | 3; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: string[] };

function formatDate(date: string): string {
  return new Intl.DateTimeFormat(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(`${date}T12:00:00`));
}

function stripTitle(markdown: string): string {
  return markdown.replace(/^# .+\n+/, "").trim();
}

function parseMarkdown(markdown: string): MarkdownBlock[] {
  const lines = stripTitle(markdown).split("\n");
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];

  function flushParagraph(): void {
    if (paragraph.length === 0) return;
    blocks.push({ type: "paragraph", text: paragraph.join(" ") });
    paragraph = [];
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();

    if (!line) {
      flushParagraph();
      continue;
    }

    if (line.startsWith("## ")) {
      flushParagraph();
      blocks.push({ type: "heading", level: 2, text: line.slice(3) });
      continue;
    }

    if (line.startsWith("### ")) {
      flushParagraph();
      blocks.push({ type: "heading", level: 3, text: line.slice(4) });
      continue;
    }

    if (/^-\s+/.test(line) || /^\d+\.\s+/.test(line)) {
      flushParagraph();
      const ordered = /^\d+\.\s+/.test(line);
      const items: string[] = [];

      while (index < lines.length) {
        const itemLine = lines[index].trim();
        const unorderedMatch = itemLine.match(/^-\s+(.+)$/);
        const orderedMatch = itemLine.match(/^\d+\.\s+(.+)$/);
        const text = ordered ? orderedMatch?.[1] : unorderedMatch?.[1];
        if (!text) {
          index -= 1;
          break;
        }
        items.push(text);
        index += 1;
      }

      blocks.push({ type: "list", ordered, items });
      continue;
    }

    paragraph.push(line);
  }

  flushParagraph();
  return blocks;
}

function BlogNav() {
  const getStartedPath = usePublicGetStartedPath();

  return (
    <nav className="blog-nav" aria-label="Blog navigation">
      <Link className="query-marketing-brand" to="/">
        <img src={connectaiMark} alt="" />
        <span>
          Connect<b>AI</b>
        </span>
      </Link>
      <div className="query-marketing-links" aria-label="Page sections">
        <Link to="/blog">Blog</Link>
        <Link to="/#access">Access</Link>
      </div>
      <Link className="query-nav-button" to={getStartedPath}>
        Get started
      </Link>
    </nav>
  );
}

function BlogCard({ post }: { post: BlogPost }) {
  return (
    <article className="blog-card">
      <div className="blog-card-meta">
        <time dateTime={post.date}>{formatDate(post.date)}</time>
        <span>{post.readingMinutes} min read</span>
      </div>
      <h2>
        <Link to={`/blog/${post.slug}`}>{post.title}</Link>
      </h2>
      <p>{post.excerpt}</p>
      <div className="blog-tags" aria-label="Tags">
        {post.tags.slice(0, 3).map((tag) => (
          <span key={tag}>{tag}</span>
        ))}
      </div>
    </article>
  );
}

function BlogIndex() {
  useEffect(() => {
    document.title = "ConnectAI blog";
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    description?.setAttribute(
      "content",
      "Read the ConnectAI launch series on company brains, approvals, citations, learning, and owner-hours returned.",
    );
  }, []);

  return (
    <main className="blog-page">
      <BlogNav />
      <header className="blog-index-hero">
        <div className="blog-wrap">
          <p className="blog-kicker">ConnectAI blog</p>
          <h1>Ideas for the self-improving company.</h1>
          <p>
            The launch series on making a company queryable, governed, and able
            to learn from owner decisions.
          </p>
        </div>
      </header>
      <section className="blog-wrap blog-grid" aria-label="Blog posts">
        {blogPosts.map((post) => (
          <BlogCard key={post.slug} post={post} />
        ))}
      </section>
    </main>
  );
}

function BlogArticle({ post }: { post: BlogPost }) {
  const blocks = parseMarkdown(post.content);
  const getStartedPath = usePublicGetStartedPath();

  useEffect(() => {
    document.title = `${post.seoTitle} | ConnectAI`;
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    description?.setAttribute("content", post.metaDescription);
  }, [post]);

  return (
    <main className="blog-page">
      <BlogNav />
      <article className="blog-wrap blog-article">
        <Link className="blog-back-link" to="/blog">
          Back to blog
        </Link>
        <header className="blog-article-header">
          <div className="blog-card-meta">
            <time dateTime={post.date}>{formatDate(post.date)}</time>
            <span>{post.readingMinutes} min read</span>
          </div>
          <h1>{post.title}</h1>
          <p>{post.excerpt}</p>
          <div className="blog-tags" aria-label="Tags">
            {post.tags.map((tag) => (
              <span key={tag}>{tag}</span>
            ))}
          </div>
        </header>

        <div className="blog-article-body">
          {blocks.map((block, index) => {
            if (block.type === "heading") {
              return block.level === 2 ? (
                <h2 key={index}>{block.text}</h2>
              ) : (
                <h3 key={index}>{block.text}</h3>
              );
            }

            if (block.type === "list") {
              const List = block.ordered ? "ol" : "ul";
              return (
                <List key={index}>
                  {block.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </List>
              );
            }

            return <p key={index}>{block.text}</p>;
          })}
        </div>

        <footer className="blog-article-cta">
          <p>{post.cta}</p>
          <Link className="query-primary-button" to={getStartedPath}>
            Get started
          </Link>
        </footer>
      </article>
    </main>
  );
}

export default function BlogPage() {
  const { slug } = useParams();

  useEffect(() => {
    document.documentElement.dataset.page = "marketing";
    document.documentElement.dataset.theme = "light";

    return () => {
      delete document.documentElement.dataset.page;
      document.documentElement.dataset.theme = readStoredMode();
    };
  }, []);

  if (!slug) return <BlogIndex />;

  const post = getBlogPost(slug);
  if (!post) {
    return (
      <main className="blog-page">
        <BlogNav />
        <section className="blog-wrap blog-missing">
          <p className="blog-kicker">Not found</p>
          <h1>That article is not live.</h1>
          <Link className="query-primary-button" to="/blog">
            Read the blog
          </Link>
        </section>
      </main>
    );
  }

  return <BlogArticle post={post} />;
}
