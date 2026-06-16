// Boot orchestration for `connectai run`. Delegates the actual stack bring-up to
// the bundled up.sh (the hardened, idempotent boot ENGINE) rather than
// re-implementing compose orchestration, then prints the next step. CON-131 scope
// items 5-7. The installer no longer owns inference downloads (CON-195); it just
// sets the inference env and starts the stack.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { composeEnv } from './compose.js'
import { CONSOLE_URL, API_HEALTH_URL } from './constants.js'
import { ui } from './ui.js'

// Run the bundled up.sh with inherited stdio so the operator sees live boot
// progress. opts.model -> OLLAMA_MODEL (useful when the operator points the ollama
// provider at a custom model slug); opts.pull === false -> SELFHOST_NO_PULL=1
// (db + api + console only, skip the loop worker); opts.inference -> SELFHOST_INFERENCE
// (ollama|byo). Resolves to the exit code; never throws.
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
// console URL, the setup-token command, and the next step. `mode` (ollama|byo)
// tailors the inference line. No secret values.
export function printNextStep(dir, mode = 'ollama') {
  const tokenCmd = `npx @connectai/selfhost token --dir ${dir}`
  const rule = '─'.repeat(64)
  const inferenceNote =
    mode === 'ollama'
      ? 'confirm inference (the endpoint is pointed at your Ollama URL)'
      : 'confirm inference (the endpoint is pointed at your hosted URL)'

  ui.raw('')
  ui.raw(ui.green(rule))
  ui.raw(ui.bold('  ConnectAI self-host is up.') + ui.dim(`   inference endpoint wired`))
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
