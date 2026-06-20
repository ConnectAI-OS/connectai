// Integration tests for the quiet/verbose boot wrapper (CON: quiet boot console).
// Uses a stub up.sh so no docker is required: the wrapper contract is that quiet
// mode hides docker noise, surfaces PHASE:: updates, and dumps captured output on
// failure.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runUpScript, printNextStep } from '../lib/boot.js'

function stubDir(scriptBody) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfhost-boot-'))
  const sdir = path.join(dir, 'scripts', 'selfhost')
  fs.mkdirSync(sdir, { recursive: true })
  fs.writeFileSync(path.join(sdir, 'up.sh'), scriptBody)
  return dir
}

function recordingSpinner() {
  const seen = []
  const factory = () => ({
    update: (t) => seen.push(`u:${t}`),
    succeed: (t) => seen.push(`s:${t}`),
    fail: (t) => seen.push(`f:${t}`),
  })
  factory.seen = seen
  return factory
}

test('quiet runUpScript hides noise, shows phases, resolves 0', async () => {
  const dir = stubDir(
    '#!/usr/bin/env bash\necho "PHASE::Pulling prebuilt images"\necho "noisy layer abc123: Pull complete"\nexit 0\n',
  )
  const spinner = recordingSpinner()
  const code = await runUpScript(dir, { verbose: false, spinner })
  assert.equal(code, 0)
  assert.ok(spinner.seen.includes('u:Pulling prebuilt images'))
  assert.ok(spinner.seen.some((l) => l.startsWith('s:')))
  assert.ok(!spinner.seen.some((l) => l.includes('noisy layer')))
})

test('quiet runUpScript dumps captured output on failure', async () => {
  const dir = stubDir('#!/usr/bin/env bash\necho "boom: real docker error"\nexit 7\n')
  const logs = []
  const orig = console.log
  console.log = (...a) => logs.push(a.join(' '))
  let code
  try {
    code = await runUpScript(dir, {
      verbose: false,
      spinner: () => ({ update() {}, succeed() {}, fail() {} }),
    })
  } finally {
    console.log = orig
  }
  assert.equal(code, 7)
  assert.ok(logs.some((l) => l.includes('real docker error')))
})

test('printNextStep summary does not surface ghcr image paths', () => {
  const logs = []
  const orig = console.log
  console.log = (...a) => logs.push(a.join(' '))
  try {
    printNextStep('/tmp/x')
  } finally {
    console.log = orig
  }
  assert.ok(!logs.join('\n').includes('ghcr.io'))
})
