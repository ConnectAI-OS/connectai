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
import { down, getBootstrapStatus, logs, printSetupToken } from './compose.js'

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
    inference: {},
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
      case '--inference-url':
        flags.inference.endpoint = argv[++i]
        break
      case '--inference-api-key':
        flags.inference.apiKey = argv[++i]
        break
      case '--inference-chat-model':
        flags.inference.chatModel = argv[++i]
        break
      case '--inference-embed-model':
        flags.inference.embedModel = argv[++i]
        break
      case '--inference':
        // Backwards-compatible no-op shim: the installer surface is endpoint-first
        // now, so `--inference ollama|byo|host|local` is accepted but ignored.
        i += 1
        break
      case '--byo-base-url':
        flags.inference.endpoint = argv[++i]
        break
      case '--byo-api-key':
        flags.inference.apiKey = argv[++i]
        break
      case '--byo-chat-model':
        flags.inference.chatModel = argv[++i]
        break
      case '--byo-embed-model':
        flags.inference.embedModel = argv[++i]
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
  // Endpoint-first inference config. A key means hosted OpenAI-compatible; no key
  // means Ollama. Generic INFERENCE_* env vars win, with BYO_* accepted as legacy
  // aliases for hosted installs.
  const inference = {
    endpoint:
      flags.inference.endpoint ??
      process.env.INFERENCE_URL ??
      process.env.BYO_INFERENCE_BASE_URL,
    apiKey:
      flags.inference.apiKey ??
      process.env.INFERENCE_API_KEY ??
      process.env.BYO_INFERENCE_API_KEY,
    chatModel:
      flags.inference.chatModel ??
      flags.model ??
      process.env.INFERENCE_CHAT_MODEL ??
      process.env.BYO_CHAT_MODEL,
    embedModel:
      flags.inference.embedModel ??
      process.env.INFERENCE_EMBED_MODEL ??
      process.env.BYO_EMBED_MODEL,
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

  // 3b. Inference config (CON-195). Write the provider settings into .env from the
  //     operator's endpoint settings. Secret VALUES are never printed (names only).
  ui.step('Configuring inference endpoint.')
  const inf = applyInferenceEnv(flags.dir, inference)
  if (inf.changedKeys.length > 0) {
    ui.ok(`set: ${inf.changedKeys.join(', ')}.`)
  } else {
    ui.ok('inference settings already in place; left them as-is.')
  }
  if (inf.kind === 'ollama') {
    ui.detail('Using an operator-managed inference endpoint (Ollama semantics, no bundled Ollama pulled).')
  } else if (inf.kind === 'byo') {
    ui.detail('Using your hosted OpenAI-compatible endpoint (no bundled Ollama pulled).')
    for (const k of inf.missingHosted) {
      ui.warn(`${k} is not set; the brain cannot answer until you add it to deploy/selfhost/.env.`)
    }
  }

  // 4. Boot (delegate to the bundled up.sh: pull images, vault, provision, stack,
  //    wait health). The installer never pulls or starts Ollama itself; --no-pull
  //    still brings up db + api + console only.
  if (!flags.pull) {
    ui.step('Booting db + api + console (--no-pull: skipping the loop worker).')
  } else {
    ui.step('Booting the stack (pulling images; inference stays external).')
  }
  const bootCode = await runUpScript(flags.dir, {
    model: flags.model,
    pull: flags.pull,
    inference: inf.kind,
  })
  if (bootCode !== 0) {
    ui.error(`boot failed (up.sh exited ${bootCode}). See the logs above, then:`)
    ui.info(`  npx @connectai/selfhost logs --dir ${flags.dir}`)
    return bootCode
  }

  // 5. Output.
  printNextStep(flags.dir, inf.kind)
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
  const { found, lines } = deps.printSetupToken(flags.dir)
  if (!found) {
    deps.ui.warn('no setup token found in the api logs yet.')
    if (status.known && !status.configured) {
      deps.ui.info('Bootstrap is still open, so the api may still be starting up.')
    }
    deps.ui.info('The token is logged once at api boot. If the stack just started, wait a few')
    deps.ui.info(`seconds and retry, or check:  npx @connectai/selfhost logs --dir ${flags.dir} api`)
    return 1
  }
  for (const l of lines) deps.ui.raw(l.trim())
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
             stack, print the
             console URL + next step
  down       stop the stack (add -v to also remove volumes / wipe the brain)
  logs       tail stack logs (e.g. \`logs api\`)
  token      print the one-time first-run setup token, or tell you the instance
             is already configured
  help       show this help
  version    print the version

Flags:
  --dir <path>          working directory (default: ~/.connectai)
  --inference-url <url>        inference endpoint URL
  --inference-api-key <key>    hosted endpoint API key (if set, installer uses BYO mode)
  --inference-chat-model <m>   chat model slug for your inference endpoint
  --inference-embed-model <m>  1024-dim embed model slug for your endpoint
  --model <name>               legacy alias for --inference-chat-model (default: ${DEFAULT_CHAT_MODEL})
  --no-pull             skip the loop worker (brings up db + api + console only)
  --tag <tag>           GHCR image tag to run (default: the pinned bundled tag)
  --yes, -y             non-interactive (already the default; accepted for CI)
  -h, --help            this help
  -v, --version         version

  (Also reads INFERENCE_* env vars; BYO_* and --inference are accepted as legacy aliases.)

Examples:
  npx @connectai/selfhost run
  npx @connectai/selfhost run --inference-url http://host.docker.internal:11434
  npx @connectai/selfhost run \\
    --inference-url https://your-endpoint.example/v1 --inference-api-key sk-...
  npx @connectai/selfhost run --dir /opt/connectai --no-pull
  npx @connectai/selfhost token
  npx @connectai/selfhost down -v
`)
  return 0
}
