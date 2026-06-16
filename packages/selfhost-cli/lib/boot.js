// Boot orchestration for `connectai run`. Delegates the actual stack bring-up to
// the bundled up.sh (the hardened, idempotent boot ENGINE) rather than
// re-implementing compose orchestration, then pulls models (soft-fail) and prints
// the next step. CON-131 scope items 5-7.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { composeEnv } from './compose.js'
import { CONSOLE_URL, API_HEALTH_URL } from './constants.js'
import { ui } from './ui.js'

// Run the bundled up.sh with inherited stdio so the operator sees live boot
// progress. Resolves to the exit code; never throws.
export function runUpScript(dir) {
  const script = path.join(dir, 'scripts', 'selfhost', 'up.sh')
  return new Promise((resolve) => {
    const child = spawn('bash', [script], {
      stdio: 'inherit',
      cwd: dir,
      env: composeEnv(dir),
    })
    child.on('error', () => resolve(127))
    child.on('exit', (code) => resolve(code ?? 0))
  })
}

// Final operator-facing summary: console URL, the setup-token command, and the
// single next step.
export function printNextStep(dir) {
  const tokenCmd = `npx @connectai/selfhost token --dir ${dir}`
  ui.raw('')
  ui.raw(ui.bold(ui.green('============================================================')))
  ui.raw(ui.bold('  ConnectAI self-host is up.'))
  ui.raw('')
  ui.raw(`  Console:  ${ui.cyan(CONSOLE_URL)}`)
  ui.raw(`  API:      ${ui.cyan(API_HEALTH_URL)}`)
  ui.raw('')
  ui.raw('  NEXT STEP: open the console and run the first-run wizard.')
  ui.raw(`    1. Get the one-time setup token:  ${ui.bold(tokenCmd)}`)
  ui.raw(`    2. Open ${ui.cyan(CONSOLE_URL)}, paste it, set the admin password,`)
  ui.raw('       confirm inference (a model is pre-pulled), and connect a source.')
  ui.raw(ui.bold(ui.green('============================================================')))
  ui.raw('')
}
