import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { DEFAULT_IMAGE_TAG } from "../../packages/selfhost-cli/lib/constants.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(here, "..", "..");
const script = resolve(root, "scripts/selfhost/up.sh");
const buildScript = resolve(root, "scripts/selfhost/build-images.sh");
const imageCompose = resolve(root, "docker-compose.selfhost.images.yml");

test("prints usage and exits 0 for --help", () => {
  const output = execFileSync("bash", [script, "--help"], { encoding: "utf8" });
  assert.ok(output.includes("Usage: bash scripts/selfhost/up.sh"));
  assert.ok(
    output.includes(
      "Inference endpoint configuration lives in deploy/selfhost/.env",
    ),
  );
});

test("rejects unknown CLI args and keeps install-time UX free of inference flags", () => {
  let code = 0;
  let output = "";
  try {
    execFileSync("bash", [script, "--inference", "local"], { encoding: "utf8", stdio: "pipe" });
  } catch (err) {
    code = err.status ?? 1;
    output = String(err.stdout ?? "") + String(err.stderr ?? "");
  }
  assert.equal(code, 1);
  assert.ok(output.includes("ERROR: unknown argument: --inference"));
});

test("image-based self-host compose defaults to the packaged release tag", () => {
  const compose = fs.readFileSync(imageCompose, "utf8");
  assert.match(
    compose,
    new RegExp(`ghcr\\.io/connectai-os/connectai-app:${DEFAULT_IMAGE_TAG.replace(/\./g, "\\.")}`),
  );
  assert.match(
    compose,
    new RegExp(`ghcr\\.io/connectai-os/connectai-console:${DEFAULT_IMAGE_TAG.replace(/\./g, "\\.")}`),
  );
  assert.doesNotMatch(compose, /ghcr\.io\/connectai-os\/connectai-(app|console):v0\.1\.0/);
});

test("build-images defaults to the packaged release tag instead of latest", () => {
  const tmp = fs.mkdtempSync("/tmp/connectai-selfhost-build-images-");
  const dockerLog = resolve(tmp, "docker.log");
  const dockerStub = resolve(tmp, "docker");
  fs.writeFileSync(
    dockerStub,
    `#!/usr/bin/env bash
echo "$@" >> "${dockerLog}"
exit 0
`,
    { mode: 0o755 },
  );

  execFileSync("bash", [buildScript], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, PATH: `${tmp}:${process.env.PATH ?? ""}` },
  });

  const log = fs.readFileSync(dockerLog, "utf8");
  assert.match(log, new RegExp(`ghcr\\.io/connectai-os/connectai-app:${DEFAULT_IMAGE_TAG.replace(/\./g, "\\.")}`));
  assert.match(log, new RegExp(`ghcr\\.io/connectai-os/connectai-console:${DEFAULT_IMAGE_TAG.replace(/\./g, "\\.")}`));
  assert.doesNotMatch(log, /ghcr\.io\/connectai-os\/connectai-(app|console):latest/);
});
