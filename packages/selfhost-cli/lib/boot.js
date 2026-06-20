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

    const spin = spinner('Pulling prebuilt images (first run downloads several GB)')
    const captured = []
    const child = spawn('bash', [script], {
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: dir,
      env: { ...baseEnv, CONNECTAI_QUIET: '1' },
    })

    // Line-buffer both streams so a marker or a warning split across chunks is
    // reassembled before we inspect it. PHASE:: lines drive the spinner; every
    // other line is captured for the failure dump and the success warning scan.
    let outBuf = ''
    let errBuf = ''
    const drain = (prev, chunk, onLine) => {
      const lines = (prev + chunk).split('\n')
      const remainder = lines.pop() ?? ''
      for (const line of lines) onLine(line)
      return remainder
    }
    child.stdout.on('data', (chunk) => {
      outBuf = drain(outBuf, chunk, (line) => {
        if (line.startsWith('PHASE::')) spin.update(line.slice('PHASE::'.length))
        else captured.push(line)
      })
    })
    child.stderr.on('data', (chunk) => {
      errBuf = drain(errBuf, chunk, (line) => captured.push(line))
    })

    // Resolve on 'close' (all stdio drained), not 'exit' (process gone but pipes
    // may still hold the tail), so the dumped output on failure is complete. The
    // `done` guard keeps a spawn 'error' from also running the close branch.
    let exitCode = 0
    let done = false
    const finish = (code) => {
      if (done) return
      done = true
      resolve(code)
    }
    child.on('error', () => {
      spin.fail('could not start the boot engine.')
      finish(127)
    })
    child.on('exit', (code) => {
      exitCode = code ?? 0
    })
    child.on('close', () => {
      if (done) return
      if (outBuf) captured.push(outBuf)
      if (errBuf) captured.push(errBuf)
      if (exitCode === 0) {
        spin.succeed('Stack is up.')
        // up.sh emits advisory WARNING/ERROR lines (console-not-serving, remote
        // origin / scheme misconfig) that do NOT fail the boot. They must surface
        // even on success, so a green spinner never hides a real problem. Route
        // each by its own severity rather than flattening ERROR down to a warning.
        const advisories = captured.filter((line) => /^\s*(WARNING|ERROR):/.test(line))
        for (const line of advisories) {
          const text = line.replace(/^\s*(WARNING|ERROR):\s*/, '')
          if (/^\s*ERROR:/.test(line)) ui.error(text)
          else ui.warn(text)
        }
        if (advisories.length > 0) {
          ui.detail('Re-run with --verbose for the full boot output.')
        }
        finish(0)
      } else {
        spin.fail(`boot failed (exit ${exitCode}). Full output below.`)
        for (const line of captured) ui.raw(line)
        finish(exitCode || 1)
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
