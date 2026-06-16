// `@connectai/selfhost` CLI entry. Dependency-free arg parsing + command dispatch.
//
// Commands:  run (default), down, logs, token, help, version
// Flags:     --dir <path>   working dir (default ~/.connectai)
//            --model <name> override the chat model to pull (run only)
//            --no-pull      skip model pull (run only)
//            --yes / -y     non-interactive (already the default; accepted for CI)
//            --tag <tag>    override the GHCR image tag (sets CONNECTAI_IMAGE_TAG)
//            -h / --help    usage
//            -v / --version package version
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_DIR, DEFAULT_CHAT_MODEL } from './constants.js'
import { ui } from './ui.js'
import { runPreflight } from './preflight.js'
import { materializeAssets } from './assets.js'
import { ensureEnvFile, applyInferenceEnv } from './env.js'
import { runUpScript, printNextStep } from './boot.js'
import { down, logs, printSetupToken } from './compose.js'
import {
  DEFAULT_INFERENCE_MODE,
  parseInferenceMode,
  usesBundledOllama,
} from './inference.js'

const KNOWN_COMMANDS = new Set(['run', 'down', 'logs', 'token', 'help', 'version'])

// Parse argv into { command, flags, rest }. `rest` collects trailing pass-through
// args (e.g. `logs api`). Unknown leading token => treated as the command so we can
// reject it with a helpful message.
export function parseArgs(argv) {
  const flags = {
    dir: DEFAULT_DIR,
    model: DEFAULT_CHAT_MODEL,
    pull: true,
    yes: false,
    tag: undefined,
    inference: DEFAULT_INFERENCE_MODE,
    byo: {},
  }
  const rest = []
  let command
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (command === undefined && !a.startsWith('-')) {
      command = a
      continue
    }
    switch (a) {
      case '--dir':
        flags.dir = path.resolve(argv[++i] ?? DEFAULT_DIR)
        break
      case '--model':
        flags.model = argv[++i] ?? DEFAULT_CHAT_MODEL
        break
      case '--tag':
        flags.tag = argv[++i]
        break
      case '--inference':
        flags.inference = argv[++i]
        break
      case '--byo-base-url':
        flags.byo.baseUrl = argv[++i]
        break
      case '--byo-api-key':
        flags.byo.apiKey = argv[++i]
        break
      case '--byo-chat-model':
        flags.byo.chatModel = argv[++i]
        break
      case '--byo-embed-model':
        flags.byo.embedModel = argv[++i]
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
  return { command: command ?? 'run', flags, rest }
}

export async function main(argv) {
  const { command, flags, rest } = parseArgs(argv)

  if (flags.help && command !== 'help') return printHelp()
  if (flags.tag) process.env.CONNECTAI_IMAGE_TAG = flags.tag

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

async function cmdRun(flags) {
  ui.banner()

  // 0. Resolve the inference mode (local|byo|host). Invalid values fail loud and
  //    early, before we touch Docker or the disk.
  let mode
  try {
    mode = parseInferenceMode(flags.inference)
  } catch (e) {
    ui.error(e.message)
    return 1
  }
  // BYO settings come from the flags or, as a pass-through, the process env. Secret
  // values are never echoed.
  const byo = {
    baseUrl: flags.byo.baseUrl ?? process.env.BYO_INFERENCE_BASE_URL,
    apiKey: flags.byo.apiKey ?? process.env.BYO_INFERENCE_API_KEY,
    chatModel: flags.byo.chatModel ?? process.env.BYO_CHAT_MODEL,
    embedModel: flags.byo.embedModel ?? process.env.BYO_EMBED_MODEL,
  }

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

  // 3b. Inference mode (CON-195). Write the provider settings into .env; for byo/host
  //     this is what makes the bundled Ollama optional. Secret VALUES are never
  //     printed (names only).
  ui.step(`Configuring inference: ${ui.bold(mode)}.`)
  const inf = applyInferenceEnv(flags.dir, mode, byo)
  if (inf.changedKeys.length > 0) {
    ui.ok(`set: ${inf.changedKeys.join(', ')}.`)
  } else {
    ui.ok('inference settings already in place; left them as-is.')
  }
  if (mode === 'local') {
    ui.detail('Bundled Ollama + a local model are used (offline, no key).')
  } else if (mode === 'host') {
    ui.detail('Reusing your host Ollama at host.docker.internal:11434 (no bundled Ollama pulled).')
  } else if (mode === 'byo') {
    ui.detail('Using your own hosted endpoint (no bundled Ollama pulled).')
    for (const k of inf.missingByo) {
      ui.warn(`${k} is not set; the brain cannot answer until you add it to deploy/selfhost/.env.`)
    }
  }

  // 4. Boot (delegate to the bundled up.sh: pull images, vault, provision, stack,
  //    wait health). Under --inference local the compose `local` profile pulls the
  //    bundled Ollama image + runs the one-shot model-pull init (which gates the loop
  //    worker); --model selects the chat model. byo/host enable no profile, so NEITHER
  //    Ollama image is pulled. --no-pull brings up db + api + console only.
  const local = usesBundledOllama(mode)
  if (!flags.pull) {
    ui.step('Booting db + api + console (--no-pull: skipping the model download + loop worker).')
  } else if (local) {
    ui.step('Booting the stack (pulling images + a local model; this is the long step).')
  } else {
    ui.step('Booting the stack (pulling images; no bundled Ollama for this inference mode).')
  }
  const bootCode = await runUpScript(flags.dir, {
    model: flags.model,
    pull: flags.pull,
    inference: mode,
  })
  if (bootCode !== 0) {
    ui.error(`boot failed (up.sh exited ${bootCode}). See the logs above, then:`)
    ui.info(`  npx @connectai/selfhost logs --dir ${flags.dir}`)
    return bootCode
  }

  // 5. Output.
  printNextStep(flags.dir, mode)
  return 0
}

function cmdToken(flags) {
  const { found, lines } = printSetupToken(flags.dir)
  if (!found) {
    ui.warn('no setup token found in the api logs yet.')
    ui.info('The token is logged once at api boot. If the stack just started, wait a few')
    ui.info(`seconds and retry, or check:  npx @connectai/selfhost logs --dir ${flags.dir} api`)
    return 1
  }
  for (const l of lines) ui.raw(l.trim())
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

Commands:
  run        (default) pre-flight, materialize assets, write .env, boot the
             stack (pulls a local model under --inference local), print the
             console URL + next step
  down       stop the stack (add -v to also remove volumes / wipe the brain)
  logs       tail stack logs (e.g. \`logs api\`)
  token      print the one-time first-run setup token (from the api logs)
  help       show this help
  version    print the version

Flags:
  --dir <path>          working directory (default: ~/.connectai)
  --inference <mode>    inference backend: local | host | byo (default: local)
                          local: bundled Ollama + a local model (offline, no key)
                          host:  reuse your existing host Ollama install + models
                          byo:   your own hosted OpenAI-compatible endpoint
                        host/byo pull NEITHER Ollama image (the big footprint win).
  --model <name>        local chat model to pull (default: ${DEFAULT_CHAT_MODEL}; --inference local)
  --byo-base-url <url>  BYO endpoint base URL    (--inference byo)
  --byo-api-key <key>   BYO endpoint API key     (--inference byo)
  --byo-chat-model <m>  BYO chat model slug      (--inference byo)
  --byo-embed-model <m> BYO 1024-dim embed model (--inference byo)
  --no-pull             skip the model pull (brings up db + api + console only)
  --tag <tag>           GHCR image tag to run (default: the pinned bundled tag)
  --yes, -y             non-interactive (already the default; accepted for CI)
  -h, --help            this help
  -v, --version         version

  (BYO settings also read from the matching BYO_* environment variables.)

Examples:
  npx @connectai/selfhost run
  npx @connectai/selfhost run --inference host
  npx @connectai/selfhost run --inference byo \\
    --byo-base-url https://your-endpoint.example/v1 --byo-api-key sk-...
  npx @connectai/selfhost run --dir /opt/connectai --no-pull
  npx @connectai/selfhost token
  npx @connectai/selfhost down -v
`)
  return 0
}
