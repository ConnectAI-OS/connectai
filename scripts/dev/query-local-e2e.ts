// query-local-e2e: one-command local browser smoke for the seeded /ask flow.
//
// It preflights the real local dependencies, starts `npm run dev:stack` with the
// demo seed and Ollama enabled, waits for API/web/Firebase/Ollama readiness, then
// runs apps/web/e2e/query-local.spec.ts. It does not create an auth bypass and it
// does not provide a Dockerless mode: auth still goes through the Firebase Auth
// emulator, and data still comes from the real local stack.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const ROOT = resolve(new URL("../..", import.meta.url).pathname);
const API_BASE = process.env["API_BASE"] ?? "http://localhost:4000";
const WEB_BASE = process.env["PLAYWRIGHT_BASE_URL"] ?? "http://localhost:5173";
const FIREBASE_AUTH_EMULATOR_HOST =
  process.env["FIREBASE_AUTH_EMULATOR_HOST"] ?? "127.0.0.1:9099";
const OLLAMA_BASE_URL = process.env["OLLAMA_BASE_URL"] ?? "http://localhost:11434";
const OLLAMA_MODEL = process.env["OLLAMA_MODEL"] ?? "qwen3.5:latest";
const OLLAMA_EMBED_MODEL = process.env["OLLAMA_EMBED_MODEL"] ?? "mxbai-embed-large";
const PLAYWRIGHT_HEADLESS = process.env["PLAYWRIGHT_HEADLESS"] ?? "0";
const PLAYWRIGHT_SLOW_MO_MS = process.env["PLAYWRIGHT_SLOW_MO_MS"] ?? "300";

function runCheck(command: string, args: string[], message: string): void {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    throw new Error(`${message}${output ? `\n\n${output}` : ""}`);
  }
}

async function fetchOk(url: string): Promise<boolean> {
  try {
    const res = await fetch(url);
    return res.ok;
  } catch {
    return false;
  }
}

async function waitFor(label: string, url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fetchOk(url)) {
      console.log(`[query-local-e2e] ${label}: ready`);
      return;
    }
    await sleep(1000);
  }
  throw new Error(`[query-local-e2e] ${label} did not become ready at ${url}`);
}

function firstExisting(paths: string[]): string | null {
  return paths.find((p) => existsSync(p)) ?? null;
}

function discoverPlaywrightChromium(): string | null {
  const explicit = process.env["PLAYWRIGHT_CHROMIUM_EXECUTABLE"];
  if (explicit) return existsSync(explicit) ? explicit : null;

  const cacheRoot = join(homedir(), ".cache", "ms-playwright");
  const cached: string[] = [];
  try {
    for (const entry of readdirSync(cacheRoot)) {
      if (!entry.startsWith("chromium-")) continue;
      cached.push(join(cacheRoot, entry, "chrome-linux64", "chrome"));
    }
  } catch {
    // No cache is fine; fall through to system paths.
  }

  return firstExisting([
    ...cached.sort().reverse(),
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/snap/bin/chromium",
  ]);
}

async function preflight(): Promise<string> {
  console.log("[query-local-e2e] preflight");
  runCheck("docker", ["ps"], "Docker is required and must be reachable for npm run dev:stack.");
  runCheck("java", ["-version"], "Java/JRE is required for the Firebase Auth emulator. Install default-jre.");

  const tagsOk = await fetchOk(`${OLLAMA_BASE_URL}/api/tags`);
  if (!tagsOk) {
    throw new Error(
      `Ollama is not reachable at ${OLLAMA_BASE_URL}. Start ollama serve and pull ${OLLAMA_MODEL}.`,
    );
  }

  const chromium = discoverPlaywrightChromium();
  if (!chromium) {
    throw new Error(
      "No Playwright Chromium executable found. Run `npx playwright install chromium` or set PLAYWRIGHT_CHROMIUM_EXECUTABLE.",
    );
  }

  console.log(`[query-local-e2e] playwright chromium: ${chromium}`);
  return chromium;
}

async function main(): Promise<void> {
  const chromium = await preflight();

  const env = {
    ...process.env,
    COBRAIN_SEED_DEMO: "1",
    COBRAIN_INFERENCE_PROVIDER: "ollama",
    OLLAMA_BASE_URL,
    OLLAMA_MODEL,
    OLLAMA_EMBED_MODEL,
    PLAYWRIGHT_BASE_URL: WEB_BASE,
    PLAYWRIGHT_CHROMIUM_EXECUTABLE: chromium,
    PLAYWRIGHT_HEADLESS,
    PLAYWRIGHT_SLOW_MO_MS,
  };

  console.log("[query-local-e2e] starting dev stack");
  const stack = spawn("npm", ["run", "dev:stack"], {
    cwd: ROOT,
    env,
    stdio: "inherit",
    detached: true,
  });

  let shuttingDown = false;
  const stopStack = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (stack.pid) {
      try {
        process.kill(-stack.pid, "SIGINT");
      } catch {
        // Process may already have exited.
      }
    }
    await sleep(1500);
  };

  process.on("SIGINT", () => {
    void stopStack().then(() => process.exit(130));
  });
  process.on("SIGTERM", () => {
    void stopStack().then(() => process.exit(143));
  });

  try {
    await waitFor("api", `${API_BASE}/health`, 120_000);
    await waitFor("web", WEB_BASE, 120_000);
    await waitFor("firebase auth emulator", `http://${FIREBASE_AUTH_EMULATOR_HOST}/`, 30_000);
    await waitFor("ollama", `${OLLAMA_BASE_URL}/api/tags`, 10_000);

    console.log(
      `[query-local-e2e] running Playwright query smoke (${PLAYWRIGHT_HEADLESS === "1" ? "headless" : "headed"}, slowMo=${PLAYWRIGHT_SLOW_MO_MS}ms)`,
    );
    const result = spawnSync(
      "npm",
      ["run", "e2e", "-w", "@connectai/web", "--", "query-local.spec.ts"],
      {
        cwd: ROOT,
        env,
        stdio: "inherit",
      },
    );
    if (result.status !== 0) {
      throw new Error(`Playwright query smoke failed with exit code ${result.status ?? "unknown"}.`);
    }
    console.log("[query-local-e2e] passed");
  } finally {
    await stopStack();
  }
}

main().catch(async (error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
