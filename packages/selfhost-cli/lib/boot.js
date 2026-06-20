// Boot orchestration for `connectai run`. Delegates the actual stack bring-up to
// the bundled up.sh (the hardened, idempotent boot ENGINE) rather than
// re-implementing compose orchestration, then prints the next step.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { composeEnv } from './compose.js'
import {
  CONSOLE_URL,
  SETUP_URL,
  API_HEALTH_URL,
  DEFAULT_CHAT_MODEL,
  EMBED_MODEL,
} from './constants.js'
import { ui } from './ui.js'

// Run the bundled up.sh and resolve to its exit code (never throws).
//
// Quiet (default): the docker pull / compose output is captured silently and the
// operator sees a single spinner driven by the engine's `PHASE::<label>` markers,
// then a one-line summary. On a non-zero exit the full captured output is dumped so
// nothing is hidden when it matters. Verbose (`--verbose` / CONNECTAI_VERBOSE=1):
// inherit stdio for the full live docker output, as before. The `spinner` factory
// is injectable for tests.
export function runUpScript(dir, { verbose = false, spinner = ui.spinner } = {}) {
  const script = path.join(dir, 'scripts', 'selfhost', 'up.sh')
  const baseEnv = composeEnv(dir)
  return new Promise((resolve) => {
    if (verbose) {
      const child = spawn('bash', [script], { stdio: 'inherit', cwd: dir, env: baseEnv })
      child.on('error', () => resolve(127))
      child.on('exit', (code) => resolve(code ?? 0))
      return
    }

    const spin = spinner(
      'Booting the ConnectAI stack (this can take a few minutes on first run)',
    )
    const captured = []
    const child = spawn('bash', [script], {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: dir,
      env: { ...baseEnv, CONNECTAI_QUIET: '1' },
    })
    let buf = ''
    child.stdout.on('data', (chunk) => {
      buf += chunk
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        if (line.startsWith('PHASE::')) spin.update(line.slice('PHASE::'.length))
        else captured.push(line)
      }
    })
    child.stderr.on('data', (chunk) => captured.push(String(chunk).replace(/\n$/, '')))
    child.on('error', () => {
      spin.fail('could not start the boot engine.')
      resolve(127)
    })
    child.on('exit', (code) => {
      if (buf) captured.push(buf)
      if ((code ?? 0) === 0) {
        spin.succeed('Stack is up.')
        resolve(0)
      } else {
        spin.fail(`boot failed (exit ${code}). Full output below.`)
        for (const line of captured) ui.raw(line)
        resolve(code ?? 1)
      }
    })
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
  ui.raw(`  Installer: ${ui.cyan('npx @connectai/selfhost run')}`)
  ui.raw(`  Console:  ${ui.cyan(CONSOLE_URL)}`)
  ui.raw(`  Setup:    ${ui.cyan(SETUP_URL)}`)
  ui.raw(`  API:      ${ui.cyan(API_HEALTH_URL)}`)
  ui.raw(`  Default endpoint models: ${DEFAULT_CHAT_MODEL} + ${EMBED_MODEL}`)
  ui.raw('')
  ui.raw('  NEXT STEP: copy the one-time setup token, then open the setup URL.')
  ui.raw(`    1. Get the one-time setup token:  ${ui.bold(tokenCmd)}`)
  ui.raw(`    2. Open ${ui.cyan(SETUP_URL)} and paste the token.`)
  ui.raw('    3. Create the first administrator, confirm inference, and connect a source.')
  ui.raw(ui.bold(ui.green('============================================================')))
  ui.raw('')
}
