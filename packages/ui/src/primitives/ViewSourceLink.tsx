/**
 * ViewSourceLink (@connectai/ui): the "view source" breadcrumb affordance.
 *
 * PRIVACY + GROUNDING (BINDING, database.md section 6): the durable citation is
 * the DERIVED statement itself; the breadcrumb re-fetch of the live original is a
 * BEST-EFFORT enrichment, never a precondition. This component renders a "view
 * source" link to the breadcrumb's permalink (the live original) when one exists,
 * and DEGRADES HONESTLY to "derived; source no longer available" (a dead
 * breadcrumb) when there is no permalink. The SPA stores NO fetched raw content:
 * the link is a plain href to the source system; we never fetch + render the body.
 *
 * The breadcrumb shape is { provider, externalId, permalink } (the only durable
 * provenance). We read ONLY permalink for the link target; we never render a raw
 * subject / body / name (there is none in a breadcrumb).
 *
 * No em dashes (CLAUDE.md).
 */
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';

import { palette } from '../theme/tokens';

function permalinkOf(breadcrumb: unknown): string | null {
  if (!breadcrumb || typeof breadcrumb !== 'object') return null;
  // A breadcrumb may be a single { provider, externalId, permalink } or an array
  // of them (e.g. a Summary's breadcrumbs). Take the first with a permalink.
  const arr = Array.isArray(breadcrumb) ? breadcrumb : [breadcrumb];
  for (const b of arr) {
    if (b && typeof b === 'object') {
      const link = (b as Record<string, unknown>)['permalink'];
      if (typeof link === 'string' && /^https?:\/\//i.test(link)) return link;
    }
  }
  return null;
}

export default function ViewSourceLink({
  breadcrumb,
  testId,
}: {
  breadcrumb: unknown;
  testId?: string;
}) {
  const permalink = permalinkOf(breadcrumb);

  if (!permalink) {
    // The dead-breadcrumb state (design-review-decisions): degrade honestly.
    return (
      <Typography
        variant="caption"
        sx={{ color: palette.text.tertiary, fontStyle: 'italic' }}
        data-testid={testId ? `${testId}-dead` : undefined}
      >
        derived; source no longer available
      </Typography>
    );
  }

  return (
    <Link
      href={permalink}
      target="_blank"
      rel="noopener noreferrer"
      variant="caption"
      sx={{ color: palette.accent.main, fontWeight: 600 }}
      data-testid={testId}
    >
      view source
    </Link>
  );
}
