/**
 * PageHeader: the console's standard operator-page header (the Swiss-grid "Operate"
 * eyebrow label + h1 + optional description). The eyebrow + title style was previously
 * inlined verbatim in AskPage, ConnectionsPage, and AgentTokensPage; this is the one
 * shared definition. AgentTokensPage adopts it now (S14); migrating AskPage and
 * ConnectionsPage onto it is a tracked follow-up (they keep custom below-title content,
 * an inline provider chip and a search field respectively). No em dashes (CLAUDE.md).
 */
import type { ReactNode } from "react";
import Typography from "@mui/material/Typography";

export interface PageHeaderProps {
  /** The eyebrow label (default "Operate"), the small uppercase mono kicker. */
  section?: string;
  title: string;
  /** The id the page's <section aria-labelledby> points at. */
  titleId: string;
  description?: ReactNode;
}

export default function PageHeader({ section = "Operate", title, titleId, description }: PageHeaderProps) {
  return (
    <>
      <Typography
        component="span"
        sx={{
          display: "block",
          fontFamily: "var(--con-mono)",
          fontSize: 10.5,
          letterSpacing: "0.14em",
          textTransform: "uppercase",
          // apps/web `.eyebrow` is accent-colored; the serif title sits just below.
          color: "var(--accent)",
        }}
      >
        {section}
      </Typography>
      <Typography id={titleId} variant="h1" sx={{ mt: 0.5, mb: 1 }}>
        {title}
      </Typography>
      {description ? (
        <Typography variant="body1" color="text.secondary" sx={{ mb: 2 }}>
          {description}
        </Typography>
      ) : null}
    </>
  );
}
