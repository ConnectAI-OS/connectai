// Pull the local inference models into the bundled Ollama. SOFT-FAIL by contract
// (CON-131 scope item 6): a pull failure WARNS and points at the wizard, it never
// fails the install. The stack is already healthy at this point; models only affect
// first-query latency.
import { spawn } from 'node:child_process'
import { composeArgs, composeEnv } from './compose.js'
import { DEFAULT_CHAT_MODEL, EMBED_MODEL } from './constants.js'
import { ui } from './ui.js'

export function pullOne(dir, model, { spawnImpl = spawn, composeEnvImpl = composeEnv } = {}) {
  return new Promise((resolve) => {
    // `docker compose exec -T ollama ollama pull <model>` streams progress to the
    // inherited stdout. -T disables TTY allocation (safe in non-interactive runs).
    const child = spawnImpl('docker', [...composeArgs(dir), 'exec', '-T', 'ollama', 'ollama', 'pull', model], {
      stdio: 'inherit',
      env: composeEnvImpl(dir),
    })
    child.on('error', () => resolve(false))
    child.on('exit', (code) => resolve(code === 0))
  })
}

// Pull the chat model (override via --model) + the embedding model. Returns a
// summary; the caller decides messaging. Always resolves (never rejects).
export async function pullModels(dir, { chatModel = DEFAULT_CHAT_MODEL } = {}) {
  const targets = [chatModel, EMBED_MODEL]
  const results = []
  for (const model of targets) {
    ui.step(`Pulling model ${ui.bold(model)} into the bundled Ollama (this can take a while).`)
    const ok = await pullOne(dir, model)
    results.push({ model, ok })
    if (ok) ui.ok(`pulled ${model}`)
    else ui.warn(`could not pull ${model}; you can pull it later from the setup wizard.`)
  }
  return results
}
