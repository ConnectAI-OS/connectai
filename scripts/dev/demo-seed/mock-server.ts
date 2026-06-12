// Spawn the shared provider mock HTTP server (scripts/test/provider-mock-server.js) and capture its
// OS-assigned port. Connectors are pointed at it via the per-provider base-URL override envs
// (GMAIL_API_URL / GOOGLE_CALENDAR_API_URL / GRANOLA_API_URL / ...). Mirrors the handshake in
// scripts/dev/mock-provider-e2e.ts. No em dashes (CLAUDE.md).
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

  const port = await new Promise<number>((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("mock server did not print a port in 10s")), 10_000);
    child.stdout?.on("data", (d) => {
      buf += String(d);
      const line = buf.split("\n")[0]?.trim();
      const parsed = line ? parseInt(line, 10) : NaN;
      if (Number.isFinite(parsed) && parsed > 0) {
        clearTimeout(timer);
        resolve(parsed);
      }
    });
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`mock server exited early (${code})`)));
  });

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    stop: () => child.kill(),
  };
}
