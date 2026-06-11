/**
 * ClarifyChips (@connectai/ui): renders a CLARIFY turn (the loop asked one
 * bounded question instead of guessing). The `answer.answer` is the question (an
 * assistant prompt, NOT a grounded answer, so no freshness or citation chrome),
 * and `answer.options` are keyboard-operable choice chips. Clicking a chip (or
 * pressing Enter/Space on it) submits its label as the next turn via `onOption`
 * (the resume). When `onOption` is omitted the chips are display-only (a
 * read-only render of a past clarify turn).
 *
 * A11y: the block is a labelled group; each chip is a real button (MUI Chip with
 * onClick) so it is focusable and Enter/Space-activated. No em dashes (CLAUDE.md).
 */
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Chip from '@mui/material/Chip';
import Typography from '@mui/material/Typography';

import { palette } from '../theme/tokens';
import type { UiClarifyOption, UiQueryAnswer } from '../types';

export type ClarifyOption = UiClarifyOption;

export default function ClarifyChips({
  answer,
  onOption,
}: {
  answer: UiQueryAnswer;
  onOption?: (option: ClarifyOption) => void;
}) {
  const options = answer.options ?? [];
  return (
    <Box data-testid="answer-clarify" role="group" aria-label="Clarifying question">
      <Typography
        variant="body1"
        sx={{ color: palette.text.primary, whiteSpace: 'pre-wrap', mb: options.length > 0 ? 1.5 : 0 }}
      >
        {answer.answer}
      </Typography>
      {options.length > 0 ? (
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap data-testid="clarify-options">
          {options.map((opt, i) => (
            <Chip
              key={`${opt.ref}-${i}`}
              label={opt.label}
              data-testid={`clarify-option-${i}`}
              clickable={Boolean(onOption)}
              onClick={onOption ? () => onOption(opt) : undefined}
              aria-label={`Choose ${opt.label}`}
              sx={{ borderRadius: 1, bgcolor: palette.bg.elevated, color: palette.text.primary, fontWeight: 500 }}
            />
          ))}
        </Stack>
      ) : null}
    </Box>
  );
}
