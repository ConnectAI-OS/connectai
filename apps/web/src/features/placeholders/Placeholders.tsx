/**
 * M5b placeholders. These three surfaces (Feed, Ask, Brain) land in M5b (PR 2:
 * feed + query + brain + health). M5a mounts minimal placeholders behind the
 * auth guard so the shell navigation works end to end; M5b replaces each with
 * its real feature page (features/feed, features/ask, features/brain).
 *
 * No em dashes (CLAUDE.md).
 */

import Typography from "@mui/material/Typography";
import Box from "@mui/material/Box";

import { palette } from "@/theme";

function Placeholder({ title, blurb }: { title: string; blurb: string }) {
  return (
    <Box>
      <Typography variant="h4" sx={{ fontWeight: 700, mb: 1 }}>
        {title}
      </Typography>
      <Typography variant="body1" sx={{ color: palette.text.secondary }}>
        {blurb}
      </Typography>
      <Typography
        variant="body2"
        sx={{ color: palette.text.tertiary, mt: 2 }}
      >
        Coming in M5b.
      </Typography>
    </Box>
  );
}

export function FeedPlaceholder() {
  return (
    <Placeholder
      title="Feed"
      blurb="Your take-action feed: proffered insights and drafted actions you can approve with one tap."
    />
  );
}

export function AskPlaceholder() {
  return (
    <Placeholder
      title="Ask"
      blurb="Ask a question in plain language. Every answer is grounded, cited, and freshness-stamped."
    />
  );
}

export function BrainPlaceholder() {
  return (
    <Placeholder
      title="Brain"
      blurb="The derived company brain: entities, facts, and summaries, each traceable to its source."
    />
  );
}
