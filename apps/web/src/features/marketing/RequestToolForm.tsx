import { useId, useRef, useState, type FormEvent } from "react";

import { createToolRequest } from "@/services/toolRequestApi";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function RequestToolForm() {
  const toolInputRef = useRef<HTMLInputElement | null>(null);
  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const errorId = useId();
  const [tool, setTool] = useState("");
  const [url, setUrl] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const doSubmit = async () => {
    setError(null);
    if (!tool.trim()) {
      setError("Please enter the tool name.");
      toolInputRef.current?.focus();
      return;
    }
    if (!EMAIL_RE.test(email.trim())) {
      setError("Please enter a valid work email.");
      emailInputRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await createToolRequest({
        tool: tool.trim(),
        ...(url.trim() ? { url: url.trim() } : {}),
        email: email.trim(),
      });
      setDone(true);
    } catch {
      setError("Could not submit your request. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (ev: FormEvent) => {
    ev.preventDefault();
    void doSubmit();
  };

  if (done) {
    return (
      <div className="query-request-success" role="status" aria-live="polite">
        <strong>Thanks. We will email you when {tool.trim()} is ready or in progress.</strong>
      </div>
    );
  }

  return (
    <form className="query-request-form" onSubmit={handleSubmit} noValidate>
      {error ? (
        <div className="query-request-alert" role="alert" id={errorId}>
          <span className="query-request-alert-icon" aria-hidden="true">
            !
          </span>
          <span>{error}</span>
        </div>
      ) : null}
      <div className="query-request-field-stack">
        <label className="query-request-field">
          <span>Tool name</span>
          <input
            ref={toolInputRef}
            className="query-request-input"
            type="text"
            name="tool"
            placeholder="Asana"
            autoComplete="organization-title"
            aria-invalid={error === "Please enter the tool name." ? "true" : "false"}
            aria-describedby={error ? errorId : undefined}
            maxLength={200}
            value={tool}
            onChange={(e) => setTool(e.target.value)}
            required
          />
        </label>
        <label className="query-request-field">
          <span>Tool URL (optional)</span>
          <input
            className="query-request-input"
            type="url"
            name="url"
            placeholder="https://asana.com"
            inputMode="url"
            autoComplete="url"
            maxLength={2048}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <label className="query-request-field">
          <span>Work email</span>
          <input
            ref={emailInputRef}
            className="query-request-input"
            type="email"
            name="email"
            placeholder="you@company.com"
            autoComplete="email"
            aria-invalid={error === "Please enter a valid work email." ? "true" : "false"}
            aria-describedby={error ? errorId : undefined}
            maxLength={320}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </label>
      </div>
      <button className="query-request-submit" type="submit" disabled={busy}>
        {busy ? "Sending..." : "Request this tool"}
      </button>
      <p className="query-request-reassurance">We only use this to follow up on connector availability.</p>
    </form>
  );
}
