import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";

import darkMark from "@/assets/connectai-mark-paper.svg";
import { MarketingHero } from "@/pages/MarketingHero";

export default function MarketingHomePage() {
  const [email, setEmail] = useState("");
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.page = "marketing";
    document.documentElement.dataset.theme = "dark";

    return () => {
      delete document.documentElement.dataset.page;
      delete document.documentElement.dataset.theme;
    };
  }, []);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitted(true);
  };

  return (
    <main className="marketing-page marketing-home">
      <nav className="marketing-nav" aria-label="Marketing navigation">
        <a className="marketing-brand" href="#top">
          <img src={darkMark} alt="" />
          <span>
            Co<b>Brain</b>
          </span>
        </a>
        <div className="marketing-links" aria-label="Page sections">
          <a href="#launch-queue">Launch queue</a>
          <Link to="/marketing">Full page</Link>
        </div>
        <div className="marketing-nav-actions">
          <Link className="marketing-text-link" to="/login">
            Sign in
          </Link>
          <a className="marketing-button primary" href="#launch-queue">
            Join queue
          </a>
        </div>
      </nav>

      <MarketingHero
        primaryHref="#launch-queue"
        primaryLabel="Join launch queue"
        secondaryHref="/marketing"
        secondaryLabel="View full page"
      />

      <section className="marketing-launch" id="launch-queue">
        <div className="marketing-wrap marketing-launch-grid">
          <div className="marketing-launch-copy">
            <span className="marketing-kicker">Launch queue</span>
            <h2>Get early access when ConnectAI opens the first cohort.</h2>
            <p>
              Join the queue for founders who want company context connected,
              queryable, and ready for governed action without a setup project.
            </p>
          </div>

          <form className="marketing-launch-form" onSubmit={handleSubmit}>
            <label htmlFor="launch-email">Email</label>
            <div className="marketing-launch-row">
              <input
                id="launch-email"
                aria-label="Email"
                autoComplete="email"
                name="email"
                onChange={(event) => {
                  setEmail(event.target.value);
                  setSubmitted(false);
                }}
                placeholder="founder@company.com"
                required
                type="email"
                value={email}
              />
              <button className="marketing-button gold large" type="submit">
                Join launch queue
              </button>
            </div>
            {submitted ? (
              <p className="marketing-launch-success" data-testid="launch-queue-success">
                You are on the launch queue.
              </p>
            ) : (
              <p className="marketing-note">
                Early access updates only. No password required.
              </p>
            )}
          </form>
        </div>
      </section>
    </main>
  );
}
