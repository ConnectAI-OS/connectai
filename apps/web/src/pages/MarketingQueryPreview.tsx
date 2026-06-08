import { useState } from "react";

import { Icon } from "@/components/icons";

const SUGGESTIONS = [
  "What changed this week?",
  "What is our refund policy?",
  "What do we know about the board prep?",
];

type MarketingQueryPreviewProps = {
  submitTo?: string;
};

export default function MarketingQueryPreview({ submitTo = "/login" }: MarketingQueryPreviewProps) {
  const [question, setQuestion] = useState("");

  function submit(): void {
    window.location.assign(submitTo);
  }

  return (
    <div className="query-workbench query-marketing-workbench">
      <main className="query-stage" aria-label="Query">
        <section className="query-hero">
          <div className="query-empty-brand" data-testid="query-empty-brand">
            <div className="query-empty-mark">
              <Icon name="spark" size={22} stroke={1.8} />
            </div>
            <strong>ConnectAI</strong>
            <span>Ask across connected tools, then keep the conversation here.</span>
          </div>

          <div className="query-compact-brand" aria-hidden="true">
            <Icon name="spark" size={15} stroke={1.8} />
            <span>ConnectAI</span>
          </div>

          <form
            className="query-composer"
            onSubmit={(event) => {
              event.preventDefault();
              if (question.trim().length === 0) return;
              submit();
            }}
          >
            <Icon name="search" size={18} stroke={1.9} />
            <input
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="Ask your company anything"
              aria-label="Ask your company anything"
              data-testid="marketing-ask-input"
            />
            <button
              className="query-submit"
              type="submit"
              disabled={question.trim().length === 0}
              aria-label="Ask"
              data-testid="marketing-ask-submit"
            >
              <Icon name="arrow" size={18} stroke={2.2} />
            </button>
          </form>

          <div className="query-suggestions" aria-label="Suggested questions">
            {SUGGESTIONS.map((suggestion) => (
              <button key={suggestion} type="button" onClick={submit}>
                {suggestion}
              </button>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
