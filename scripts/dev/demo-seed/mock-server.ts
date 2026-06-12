// Spawn the shared provider mock HTTP server (scripts/test/provider-mock-server.js) and capture its
// OS-assigned port. Connectors are pointed at it via the per-provider base-URL override envs
// (GMAIL_API_URL / GOOGLE_CALENDAR_API_URL / GRANOLA_API_URL / ...).
//
// USED ONLY BY scripts/dev/mock-provider-e2e.ts (the over-the-wire governed-raw substrate proof, which
// wants real fetch-over-HTTP semantics). The demo-seed run does NOT use this: it injects an in-process
// synthetic fetch (synthetic-fetch.ts) straight into each connector's transport, with no server.
// No em dashes (CLAUDE.md).
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface MockServer {
  readonly baseUrl: string;
  stop(): void;
}

export async function startMockServer(): Promise<MockServer> {
  const scriptPath = join(__dirname, "..", "..", "test", "provider-mock-server.js");
  const child: ChildProcess = spawn("node", [scriptPath], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env },
  });
  child.stderr?.on("data", (d) => process.stderr.write(`  [mock] ${String(d).trim()}\n`));

  const stop = (): void => {
    try {
      child.kill("SIGTERM");
    } catch {
      // already exited
    }
  };

  try {
    // Wait for the server to print its port on a COMPLETE line (a newline terminator), so a port split
    // across pipe chunks (e.g. "6" then "5432\n") is never parsed as the partial prefix.
    const port = await new Promise<number>((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error("mock server did not print a port in 10s")), 10_000);
      child.stdout?.on("data", (d) => {
        buf += String(d);
        const newlineIdx = buf.indexOf("\n");
        if (newlineIdx < 0) return; // wait for the full line
        const parsed = parseInt(buf.slice(0, newlineIdx).trim(), 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          clearTimeout(timer);
          resolve(parsed);
        } else {
          clearTimeout(timer);
          reject(new Error(`mock server printed a non-port first line: ${JSON.stringify(buf.slice(0, newlineIdx))}`));
        }
      });
      child.on("error", reject);
      child.on("exit", (code) => reject(new Error(`mock server exited early (${code})`)));
    });
    return { baseUrl: `http://127.0.0.1:${port}`, stop };
  } catch (e) {
    // The handshake failed (timeout / early exit / bad line): kill the child so we never leak it.
    stop();
    throw e;
  }
}
