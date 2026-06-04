/**
 * WorkbenchAnswer: the grounded-answer / typed-decline render for the overlay.
 *
 * A thin client over one POST /query answer (QueryAnswer). The `declined`
 * outcome is a FIRST-CLASS texture (never a blank, never an error), mirroring
 * AnswerView's decline split. The decline reason selects the copy; a `stale`
 * reason offers a reconnect affordance that also closes the overlay so it does
 * not sit on top of /connections.
 *
 * No em dashes (CLAUDE.md).
 */

import { Link as RouterLink } from "react-router-dom";

import type { QueryAnswer } from "@/services/generated/api-types";

const DECLINE_TEXT: Record<string, string> = {
  "no-grounding":
    "I do not have anything connected about that yet. Connect a source or ask about something in your connected tools.",
  "coverage-limit":
    "That falls outside the window ConnectAI has covered so far. Coverage is still extending backward.",
  stale:
    "A source this would draw on needs reconnecting, so I cannot answer it as current.",
  ambiguous: "That could mean a few things. Could you narrow the question?",
};

type WorkbenchAnswerProps = {
  answer: QueryAnswer;
  onReconnect?: () => void;
};

export default function WorkbenchAnswer({ answer, onReconnect }: WorkbenchAnswerProps) {
  if (answer.declined) {
    const reason = answer.reason ?? "no-grounding";
    return (
      <section className="brain-workbench-answer" data-testid="answer-declined">
        <div className="brain-workbench-answer-copy">
          <span className="surface-kicker">Answer</span>
          <p data-testid={`decline-${reason}`}>{DECLINE_TEXT[reason] ?? DECLINE_TEXT["no-grounding"]}</p>
          {reason === "stale" ? (
            <RouterLink
              className="brain-workbench-reconnect"
              to="/connections"
              onClick={onReconnect}
              data-testid="wb-reconnect"
            >
              Reconnect a source
            </RouterLink>
          ) : null}
        </div>
      </section>
    );
  }

  return (
    <section className="brain-workbench-answer" data-testid="answer-grounded">
      <div className="brain-workbench-answer-copy">
        <span className="surface-kicker">Answer</span>
        <p className="brain-workbench-answer-prose">{answer.answer}</p>
      </div>
    </section>
  );
}
