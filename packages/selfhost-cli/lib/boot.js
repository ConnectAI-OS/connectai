// Boot orchestration for `connectai run`. Delegates the actual stack bring-up to
// the bundled up.sh (the hardened, idempotent boot ENGINE) rather than
// re-implementing compose orchestration, then prints the next step. CON-131 scope
// items 5-7. Model pull is owned by the canonical compose's first-class `model-pull`
// init service (CON-130), driven via env: this CLI only selects the chat model and
// the no-pull subset, it does not pull separately.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { composeEnv } from './compose.js'
import { CONSOLE_URL, API_HEALTH_URL } from './constants.js'
import { ui } from './ui.js'

// Run the bundled up.sh with inherited stdio so the operator sees live boot
// progress. opts.model -> OLLAMA_MODEL (the compose model-pull chat model);
// opts.pull === false -> SELFHOST_NO_PULL=1 (db + api + console only, skip the model
// download + loop worker); opts.inference -> SELFHOST_INFERENCE (local|byo|host),
// which selects the compose `local` profile (only `local` pulls/starts the bundled
// Ollama + model-pull). Resolves to the exit code; never throws.
export function runUpScript(dir, opts = {}) {
  const script = path.join(dir, 'scripts', 'selfhost', 'up.sh')
  const env = composeEnv(dir)
  if (opts.model) env.OLLAMA_MODEL = opts.model
  if (opts.pull === false) env.SELFHOST_NO_PULL = '1'
  if (opts.inference) env.SELFHOST_INFERENCE = opts.inference
  return new Promise((resolve) => {
    const child = spawn('bash', [script], {
      stdio: 'inherit',
      cwd: dir,
      env,
    })
    child.on('error', () => resolve(127))
    child.on('exit', (code) => resolve(code ?? 0))
  })
}

// Final operator-facing summary: a clean, aligned, captured-safe block with the
// console URL, the setup-token command, and the next step. `mode` (local|byo|host)
// tailors the inference line (only `local` pre-pulls a model). No secret values.
export function printNextStep(dir, mode = 'local') {
  const tokenCmd = `npx @connectai/selfhost token --dir ${dir}`
  const rule = '─'.repeat(64)
  const inferenceNote =
    mode === 'local'
      ? 'confirm inference (a local model is pre-pulled)'
      : mode === 'host'
        ? 'confirm inference (using your host Ollama)'
        : 'confirm inference (using your hosted endpoint)'

  ui.raw('')
  ui.raw(ui.green(rule))
  ui.raw(ui.bold('  ConnectAI self-host is up.') + ui.dim(`   inference: ${mode}`))
  ui.raw('')
  ui.raw(`  Console   ${ui.cyan(CONSOLE_URL)}`)
  ui.raw(`  API       ${ui.cyan(API_HEALTH_URL)}`)
  ui.raw('')
  ui.raw(ui.bold('  Next step') + '  open the console and run the first-run wizard:')
  ui.raw(`    1.  Get the one-time setup token:  ${ui.bold(tokenCmd)}`)
  ui.raw(`    2.  Open ${ui.cyan(CONSOLE_URL)}, paste it, set the admin password,`)
  ui.raw(ui.dim(`        ${inferenceNote}, then connect a source.`))
  ui.raw(ui.green(rule))
  ui.raw('')
}
