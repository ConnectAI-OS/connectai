import { useState } from "react";

import { Icon } from "@/components/icons";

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
        </section>
      </main>
    </div>
  );
}
