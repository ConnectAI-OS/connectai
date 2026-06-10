import { readFileSync } from "node:fs";

const configs = [
  {
    path: "deploy/railway/api.railway.json",
    dockerfilePath: "Dockerfile",
    healthcheckPath: "/health",
  },
  {
    path: "deploy/railway/loop-svc.railway.json",
    dockerfilePath: "Dockerfile.loop-svc",
    healthcheckPath: "/healthz",
    restartPolicyType: "ALWAYS",
  },
  {
    path: "deploy/railway/web.railway.json",
    dockerfilePath: "Dockerfile.web",
    healthcheckPath: "/",
  },
];

const errors = [];

for (const expected of configs) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(expected.path, "utf8"));
  } catch (error) {
    errors.push(`${expected.path}: ${error instanceof Error ? error.message : String(error)}`);
    continue;
  }

  if (parsed?.build?.builder !== "DOCKERFILE") {
    errors.push(`${expected.path}: build.builder must be DOCKERFILE`);
  }
  if (parsed?.build?.dockerfilePath !== expected.dockerfilePath) {
    errors.push(
      `${expected.path}: build.dockerfilePath must be ${expected.dockerfilePath}`,
    );
  }
  if (parsed?.deploy?.healthcheckPath !== expected.healthcheckPath) {
    errors.push(
      `${expected.path}: deploy.healthcheckPath must be ${expected.healthcheckPath}`,
    );
  }
  if (
    expected.restartPolicyType &&
    parsed?.deploy?.restartPolicyType !== expected.restartPolicyType
  ) {
    errors.push(
      `${expected.path}: deploy.restartPolicyType must be ${expected.restartPolicyType}`,
    );
  }

  if (!Array.isArray(parsed?.build?.watchPatterns) || parsed.build.watchPatterns.length === 0) {
    errors.push(`${expected.path}: build.watchPatterns must not be empty`);
  }
}

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exit(1);
}

console.log("Railway deploy config OK");
