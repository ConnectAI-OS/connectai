/**
 * AskPage (S8, TASK-11; REQ-U4/E5, AC-5): the payoff surface (design-brief moment
 * 5). A query bar + a transcript of question -> answer turns. On submit it calls
 * answerQuestion({ question }) (POST /query) and renders the routed answer through
 * @connectai/ui AnswerView (grounded answer + citations + freshness + coverage, OR
 * the typed `declined` / `clarifying` texture, reused honest-decline handling).
 *
 * THE DECLINE / ERROR SPLIT (do NOT conflate): a `declined` answer is a TYPED
 * outcome the router returns in the 200 body; AnswerView renders it as a
 * first-class texture (never a toast). An ApiError (4xx/5xx, e.g. inference
 * unavailable) is thrown by the client and surfaced as a Snackbar toast (REQ-W4:
 * the API names the configured provider and never falls back to ConnectAI's
 * hosted inference; the console just surfaces the message).
 *
 * PROVIDER INDICATOR (REQ-E5, C-6, AC-5): a chip from GET /config inferenceMode
 * stating the answer ran on the operator's OWN inference (local Ollama or their BYO
 * hosted endpoint). The query physically runs on the operator's inference: the S3
 * guard fail-closes any ConnectAI-gateway path server-side; this console adds NO
 * inference path of its own, so the chip is an honest surface, not a claim.
 *
 * RACE DISCIPLINE (S7 review): a busy guard blocks concurrent submits; a mountedRef
 * guards the async setState so a turn that resolves after unmount is a no-op; an
 * AbortController cancels the in-flight query on unmount (an aborted reject is a no-op,
 * not an error toast), for parity with the Connections list fetch.
 *
 * No em dashes (CLAUDE.md).
 */

import { useEffect, useRef, useState, type FormEvent } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Button from "@mui/material/Button";
import Snackbar from "@mui/material/Snackbar";
import Alert from "@mui/material/Alert";
import Paper from "@mui/material/Paper";
import Chip from "@mui/material/Chip";
import Typography from "@mui/material/Typography";

import { AnswerView } from "@connectai/ui";

import { ApiError } from "@/services/api";
import { answerQuestion } from "@/services/generated/api-client";
import type { QueryAnswer, RuntimeConfig } from "@/services/generated/api-types";
import { useRuntimeConfig } from "@/context/RuntimeConfigContext";

type InferenceMode = RuntimeConfig["inferenceMode"];

interface Turn {
  question: string;
  answer: QueryAnswer | null; // null while in flight
}

// The provider indicator copy per inference mode. "hosted" should never occur on a
// self-host console (the S3 guard forbids the ConnectAI gateway); if /config somehow
// reports it, we name the misconfiguration rather than implying our inference ran.
const PROVIDER_INDICATOR: Record<InferenceMode, string> = {
  local: "answered by: your local Ollama",
  byo: "answered by: your own hosted endpoint (BYO)",
  hosted: "inference misconfigured: self-host must use your own provider",
};

function ProviderIndicator({ mode }: { mode: InferenceMode }) {
  return (
    <Chip
      size="small"
      variant="outlined"
      data-testid="provider-indicator"
      label={PROVIDER_INDICATOR[mode]}
      sx={{
        fontFamily: "var(--con-mono)",
        fontSize: 11,
        borderRadius: 1,
        color: mode === "hosted" ? "warning.main" : "text.secondary",
      }}
    />
  );
}

export default function AskPage() {
  const { inferenceMode } = useRuntimeConfig();
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Cancel any in-flight query on unmount; the aborted reject is treated as a
      // no-op below (parity with the Connections list fetch).
      abortRef.current?.abort();
    };
  }, []);

  const submit = async (q: string): Promise<void> => {
    const trimmed = q.trim();
    // Guard concurrent submits: a clarify-chip click while a turn is in flight would
    // otherwise append a second turn that races on the closure-captured index.
    if (!trimmed || busy) return;
    setBusy(true);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const index = turns.length;
    setTurns((prev) => [...prev, { question: trimmed, answer: null }]);
    setQuestion("");
    try {
      const result = await answerQuestion({ question: trimmed }, { signal: controller.signal });
      if (!mountedRef.current || controller.signal.aborted) return;
      setTurns((prev) => prev.map((t, i) => (i === index ? { ...t, answer: result } : t)));
    } catch (err) {
      // An aborted query (unmount / superseding submit) is a no-op, never a toast.
      if (controller.signal.aborted || !mountedRef.current) return;
      // An ApiError IS a toast (distinct from a declined, which is a render).
      setToast(
        err instanceof ApiError
          ? err.message
          : "Something went wrong answering that. Please try again.",
      );
      // Drop the in-flight turn so the transcript does not show a stuck spinner.
      setTurns((prev) => prev.filter((_, i) => i !== index));
    } finally {
      if (mountedRef.current && !controller.signal.aborted) setBusy(false);
      requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }));
    }
  };

  const handleSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    void submit(question);
  };

  return (
    <Box component="section" aria-labelledby="ask-title" sx={{ maxWidth: 880 }}>
      <Typography
        component="span"
        sx={{
          fontFamily: "var(--con-mono)",
          fontSize: 11,
          letterSpacing: "0.1em",
          textTransform: "uppercase",
          color: "text.secondary",
        }}
      >
        Operate
      </Typography>
      <Typography id="ask-title" variant="h1" sx={{ mt: 0.5, mb: 1 }}>
        Ask
      </Typography>
      <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mb: 3 }} flexWrap="wrap" useFlexGap>
        <Typography variant="body1" color="text.secondary">
          Ask in plain language. Every answer is grounded in your connected sources and runs on
          your own inference.
        </Typography>
        <ProviderIndicator mode={inferenceMode} />
      </Stack>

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
              // A clarify chip resumes by submitting its label. Only the LAST turn's
              // clarify is interactive; a past clarify in scrollback is display-only.
              <AnswerView
                answer={turn.answer}
                onClarifyOption={i === turns.length - 1 ? (opt) => void submit(opt.label) : undefined}
              />
            ) : (
              <Paper sx={{ p: 3 }} data-testid={`turn-pending-${i}`}>
                <Typography variant="body2" color="text.secondary">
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
