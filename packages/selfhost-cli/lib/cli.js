// `@connectai/selfhost` CLI entry. Dependency-free arg parsing + command dispatch.
//
// Commands:  run (default), down, logs, token, help, version
// Flags:     --dir <path>   working dir (default ~/.connectai-selfhost)
//            --model <name> override the chat model to pull (run only)
//            --no-pull      skip model pull (run only)
//            --yes / -y     non-interactive (already the default; accepted for CI)
//            --tag <tag>    override the GHCR image tag (sets CONNECTAI_IMAGE_TAG)
//            -h / --help    usage
//            -v / --version package version
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_DIR, DEFAULT_CHAT_MODEL, DEFAULT_IMAGE_TAG, LEGACY_DEFAULT_DIR } from './constants.js'
import { ui } from './ui.js'
import { runPreflight } from './preflight.js'
import { materializeAssets } from './assets.js'
import { ensureEnvFile } from './env.js'
import { runUpScript, printNextStep } from './boot.js'
import { pullModels } from './models.js'
import { down, getBootstrapStatus, logs, printSetupToken } from './compose.js'

const KNOWN_COMMANDS = new Set(['run', 'down', 'logs', 'token', 'help', 'version'])

// Parse argv into { command, flags, rest }. `rest` collects trailing pass-through
// args (e.g. `logs api`). Unknown leading token => treated as the command so we can
// reject it with a helpful message.
export function parseArgs(argv) {
  const flags = { dir: DEFAULT_DIR, model: DEFAULT_CHAT_MODEL, pull: true, yes: false, tag: undefined }
  const rest = []
  let command
  let dirExplicit = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (command === undefined && !a.startsWith('-')) {
      command = a
      continue
    }
    switch (a) {
      case '--dir':
        flags.dir = path.resolve(argv[++i] ?? DEFAULT_DIR)
        dirExplicit = true
        break
      case '--model':
        flags.model = argv[++i] ?? DEFAULT_CHAT_MODEL
        break
      case '--tag':
        flags.tag = argv[++i]
        break
      case '--no-pull':
        flags.pull = false
        break
      case '--yes':
      case '-y':
        flags.yes = true
        break
      case '-h':
      case '--help':
        command = command ?? 'help'
        flags.help = true
        break
      case '-v':
      case '--version':
        // `-v` is the version command ONLY when it is the leading token. After a
        // command (e.g. `down -v` to remove volumes) it passes through verbatim.
        if (command === undefined) command = 'version'
        else rest.push(a)
        break
      default:
        // Pass-through (for logs/down). Includes anything after the command.
        rest.push(a)
    }
  }
  return { command: command ?? 'run', flags, rest, dirExplicit }
}

export async function main(argv) {
  const { command, flags, rest, dirExplicit } = parseArgs(argv)

  if (flags.help && command !== 'help') return printHelp()
  process.env.CONNECTAI_IMAGE_TAG = flags.tag || process.env.CONNECTAI_IMAGE_TAG || DEFAULT_IMAGE_TAG
  flags.dir = resolveInstallDir(flags.dir, { dirExplicit })

  switch (command) {
    case 'help':
      return printHelp()
    case 'version':
      return printVersion()
    case 'run':
      return cmdRun(flags)
    case 'down':
      ui.step('Stopping the ConnectAI self-host stack.')
      return down(flags.dir, rest)
    case 'logs':
      return logs(flags.dir, rest)
    case 'token':
      return cmdToken(flags)
    default:
      ui.error(`unknown command: ${command}`)
      printHelp()
      return 1
  }
}

export function resolveInstallDir(
  requestedDir,
  { dirExplicit = false, fsImpl = fs, uiImpl = ui } = {},
) {
  if (dirExplicit) return requestedDir
  if (isManagedLegacyInstall(LEGACY_DEFAULT_DIR, fsImpl)) {
    uiImpl.info(`reusing legacy packaged install at ${LEGACY_DEFAULT_DIR}.`)
    return LEGACY_DEFAULT_DIR
  }
  return requestedDir
}

export function isManagedLegacyInstall(dir, fsImpl = fs) {
  const composePath = path.join(dir, 'docker-compose.selfhost.yml')
  const scriptPath = path.join(dir, 'scripts', 'selfhost', 'up.sh')
  if (!fsImpl.existsSync(composePath) || !fsImpl.existsSync(scriptPath)) return false
  try {
    const compose = fsImpl.readFileSync(composePath, 'utf8')
    const script = fsImpl.readFileSync(scriptPath, 'utf8')
    return (
      (compose.includes('ghcr.io/connectai-os/connectai-app:${CONNECTAI_IMAGE_TAG') ||
        compose.includes('ghcr.io/connectai-os/connectai-api:${CONNECTAI_IMAGE_TAG')) &&
      script.includes('IMAGE-BASED / NO-SOURCE variant')
    )
  } catch {
    return false
  }
}

async function cmdRun(flags) {
  ui.banner()

  // 1. Pre-flight.
  ui.step('Pre-flight: checking Docker + Compose.')
  const pf = runPreflight(flags.dir)
  for (const w of pf.warnings) ui.warn(w)
  if (!pf.ok) {
    for (const e of pf.errors) ui.error(e)
    ui.raw('')
    ui.info('Fix the above and re-run `npx @connectai/selfhost run`.')
    return 1
  }
  ui.ok('Docker daemon reachable and Compose v2 present.')

  // 2. Materialize the bundled assets (clone-free).
  ui.step(`Materializing the self-host stack into ${ui.bold(flags.dir)}.`)
  fs.mkdirSync(flags.dir, { recursive: true })
  const written = materializeAssets(flags.dir)
  ui.ok(`wrote ${written.length} files (compose + boot scripts + .env.example).`)

  // 3. .env + secrets (idempotent, never clobbers operator values).
  ui.step('Generating .env (CSPRNG secrets; chmod 600; never overwrites your values).')
  const env = ensureEnvFile(flags.dir)
  if (env.created) ui.ok('created deploy/selfhost/.env from the example.')
  if (env.changedKeys.length > 0) {
    // Names only — secret VALUES are never printed.
    ui.ok(`generated/filled: ${env.changedKeys.join(', ')}.`)
  } else {
    ui.ok('.env already complete; left every value as-is.')
  }

  // 4. Boot (delegate to the bundled up.sh: pull images, vault, provision, stack,
  //    wait health).
  ui.step('Booting the stack (pulling prebuilt images; this is the long step).')
  const bootCode = await runUpScript(flags.dir)
  if (bootCode !== 0) {
    ui.error(`boot failed (up.sh exited ${bootCode}). See the logs above, then:`)
    ui.info(`  npx @connectai/selfhost logs --dir ${flags.dir}`)
    return bootCode
  }

  // 5. Model pull (soft-fail).
  if (flags.pull) {
    await pullModels(flags.dir, { chatModel: flags.model })
  } else {
    ui.step('Skipping model pull (--no-pull). Pull a model later from the wizard.')
  }

  // 6. Output.
  printNextStep(flags.dir)
  return 0
}

export async function cmdToken(
  flags,
  deps = { getBootstrapStatus, printSetupToken, ui },
) {
  const status = await deps.getBootstrapStatus()
  if (status.known && status.configured) {
    deps.ui.info('this self-host instance is already configured; no setup token is available.')
    deps.ui.info('Open the console login instead.')
    return 0
  }
  const { found, token } = deps.printSetupToken(flags.dir)
  if (!found) {
    deps.ui.warn('no setup token found in the api logs yet.')
    if (status.known && !status.configured) {
      deps.ui.info('Bootstrap is still open, so the api may still be starting up.')
    }
    deps.ui.info('The token is logged once at api boot. If the stack just started, wait a few')
    deps.ui.info(`seconds and retry, or check:  npx @connectai/selfhost logs --dir ${flags.dir} api`)
    return 1
  }
  deps.ui.raw(token)
  return 0
}

function printVersion() {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const pkg = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'))
  ui.raw(`${pkg.name} ${pkg.version}`)
  return 0
}

function printHelp() {
  ui.raw(`
ConnectAI self-host installer

  Takes a clean machine (only Docker + Node) to a running, health-checked
  ConnectAI brain in one command, with no source clone and no local image build.

Usage:
  npx @connectai/selfhost <command> [flags]
  connectai <command> [flags]              (after: npm i -g @connectai/selfhost)

Canonical package:
  @connectai/selfhost is the npm package name.
  \`connectai\` is only the installed binary alias; do not run \`npx connectai\`.

Commands:
  run        (default) pre-flight, materialize assets, write .env, boot the
             stack, pull local models, print the console URL + next step
  down       stop the stack (add -v to also remove volumes / wipe the brain)
  logs       tail stack logs (e.g. \`logs api\`)
  token      print the one-time first-run setup token, or tell you the instance
             is already configured
  help       show this help
  version    print the version

Flags:
  --dir <path>    working directory (default: ~/.connectai-selfhost)
  --model <name>  chat model to pull (default: ${DEFAULT_CHAT_MODEL})
  --no-pull       skip the model pull
  --tag <tag>     GHCR image tag to run (default: ${DEFAULT_IMAGE_TAG})
  --yes, -y       non-interactive (already the default; accepted for CI)
  -h, --help      this help
  -v, --version   version

Examples:
  npx @connectai/selfhost run
  npx @connectai/selfhost run --dir /opt/connectai --no-pull
  npx @connectai/selfhost token
  npx @connectai/selfhost down -v
`)
  return 0
}
