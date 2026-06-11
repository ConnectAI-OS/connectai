/**
 * AskPage (M5b): the query/chat surface. "Plain language in, plain language out".
 *
 * A plain-language input + a transcript of question -> answer turns. On submit it
 * calls answerQuestion({ question }) (POST /query, the M2 router) and renders the
 * routed answer via AnswerView (grounded answer + citations + freshness +
 * coverage, or the typed `declined` texture).
 *
 * THE DECLINE / ERROR SPLIT (do NOT conflate): a `declined` answer is a TYPED
 * outcome the router returns in the 200 body; AnswerView renders it as a
 * first-class texture (never a toast). An ApiError (a 4xx/5xx envelope, e.g. an
 * auth or inference failure) is thrown by the client and surfaced here as a
 * Snackbar toast.
 *
 * UI/agent parity: this surface is a thin client over POST /query; the loop calls
 * the same routed tools. No UI-only retrieval path.
 *
 * No em dashes (CLAUDE.md).
 */

import { useRef, useState, type FormEvent } from "react";
import Typography from "@mui/material/Typography";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Button from "@mui/material/Button";
import Snackbar from "@mui/material/Snackbar";
import Alert from "@mui/material/Alert";
import Paper from "@mui/material/Paper";

import { ApiError } from "@/services/api";
import { answerQuestion } from "@/services/generated/api-client";
import type { QueryAnswer } from "@/services/generated/api-types";
import { palette } from "@/theme";
import AnswerView from "@/features/ask/AnswerView";

interface Turn {
  question: string;
  answer: QueryAnswer | null; // null while in flight
}

export default function AskPage() {
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // S4: `sourceTypes` scopes a drill-down re-query to one provider ("search deeper in X").
  const submit = async (q: string, sourceTypes?: string[]): Promise<void> => {
    const trimmed = q.trim();
    // Guard against concurrent submits (a clarify chip click while a turn is already in flight would
    // otherwise append a second turn that races on the closure-captured index). The form button is
    // disabled while busy; this guards the chip path too.
    if (!trimmed || busy) return;
    setBusy(true);
    const index = turns.length;
    setTurns((prev) => [...prev, { question: trimmed, answer: null }]);
    setQuestion("");
    try {
      const result = await answerQuestion({
        question: trimmed,
        ...(sourceTypes && sourceTypes.length > 0 ? { sourceTypes } : {}),
      });
      setTurns((prev) =>
        prev.map((t, i) => (i === index ? { ...t, answer: result } : t)),
      );
    } catch (err) {
      // An ApiError IS a toast (distinct from a declined, which is a render).
      setToast(
        err instanceof ApiError
          ? err.message
          : "Something went wrong answering that. Please try again.",
      );
      // Drop the in-flight turn so the transcript does not show a stuck spinner.
      setTurns((prev) => prev.filter((_, i) => i !== index));
    } finally {
      setBusy(false);
      requestAnimationFrame(() =>
        bottomRef.current?.scrollIntoView({ behavior: "smooth" }),
      );
    }
  };

  const handleSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    void submit(question);
  };

  return (
    <Box>
      <Typography variant="h4" sx={{ fontWeight: 700, mb: 1 }}>
        Ask
      </Typography>
      <Typography variant="body1" sx={{ color: palette.text.secondary, mb: 3 }}>
        Ask in plain language. Every answer is grounded in your connected sources,
        cited, and stamped with how fresh it is.
      </Typography>

      <Stack spacing={2} sx={{ mb: 3 }} data-testid="ask-transcript">
        {turns.map((turn, i) => (
          <Box key={i}>
            <Typography
              variant="subtitle1"
              sx={{ fontWeight: 600, mb: 1 }}
              data-testid={`turn-question-${i}`}
            >
              {turn.question}
            </Typography>
            {turn.answer ? (
              // S4: a clarify chip resumes by submitting its label. Only the LAST turn's clarify is
              // interactive; a past clarify in scrollback is display-only (no spurious resume).
              <AnswerView
                answer={turn.answer}
                onClarifyOption={i === turns.length - 1 ? (opt) => void submit(opt.label) : undefined}
                // S4: only the LAST turn's drill-down re-queries (the same question, scoped to the provider).
                onDeepen={i === turns.length - 1 ? (provider) => void submit(turn.question, [provider]) : undefined}
              />
            ) : (
              <Paper sx={{ p: 3 }} data-testid={`turn-pending-${i}`}>
                <Typography variant="body2" sx={{ color: palette.text.tertiary }}>
                  Thinking, grounding the answer in your connected sources...
                </Typography>
              </Paper>
            )}
          </Box>
        ))}
        <div ref={bottomRef} />
      </Stack>

      <Paper component="form" onSubmit={handleSubmit} sx={{ p: 2 }}>
        <Stack direction="row" spacing={2} alignItems="flex-end">
          <TextField
            label="Ask a question"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            fullWidth
            multiline
            maxRows={4}
            disabled={busy}
            inputProps={{ "data-testid": "ask-input", "aria-label": "Ask a question" }}
          />
          <Button
            type="submit"
            variant="contained"
            disabled={busy || question.trim().length === 0}
            data-testid="ask-submit"
          >
            {busy ? "Asking..." : "Ask"}
          </Button>
        </Stack>
      </Paper>

      <Snackbar
        open={toast !== null}
        autoHideDuration={6000}
        onClose={() => setToast(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      >
        <Alert severity="error" onClose={() => setToast(null)} data-testid="ask-error-toast">
          {toast}
        </Alert>
      </Snackbar>
    </Box>
  );
}
