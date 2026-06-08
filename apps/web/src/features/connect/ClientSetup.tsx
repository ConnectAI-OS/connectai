// Section 2: MUI-style stacked, copyable per-client setup blocks, driven by the
// CLIENT_CONFIGS data table. Static, no API dependency. Adding a client is a data
// edit in clientConfigs.ts, not new markup here.
import { Snippet } from "@/features/connect/Snippet";
import { CLIENT_CONFIGS, type ClientConfig } from "@/features/connect/clientConfigs";

function ClientBlock({ cfg }: { cfg: ClientConfig }) {
  return (
    <div style={{ paddingTop: 12, borderTop: "1px solid var(--line)" }}>
      <h3>{cfg.name}</h3>
      {cfg.steps ? (
        <ol>
          {cfg.steps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ol>
      ) : null}
      {cfg.fileHint ? (
        <p className="muted">
          Add to <code>{cfg.fileHint}</code>:
        </p>
      ) : null}
      {cfg.snippet ? <Snippet value={cfg.snippet} /> : null}
    </div>
  );
}

export function ClientSetup() {
  return (
    <section className="onb-card">
      <h2>Set up your client</h2>
      {CLIENT_CONFIGS.map((cfg) => (
        <ClientBlock key={cfg.id} cfg={cfg} />
      ))}
    </section>
  );
}
