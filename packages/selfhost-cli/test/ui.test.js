// Tests for the dependency-free console UI helpers (CON: quiet boot console).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ui } from '../lib/ui.js'

test('spinner emits discrete phase + success lines when not a TTY', () => {
  const logs = []
  const orig = console.log
  console.log = (...a) => logs.push(a.join(' '))
  try {
    const s = ui.spinner('Booting')
    s.update('Pulling prebuilt images')
    s.succeed('Stack is up.')
  } finally {
    console.log = orig
  }
  assert.ok(logs.some((l) => l.includes('Pulling prebuilt images')))
  assert.ok(logs.some((l) => l.includes('Stack is up.')))
})

test('spinner.fail writes to stderr without throwing', () => {
  const errs = []
  const orig = console.error
  console.error = (...a) => errs.push(a.join(' '))
  try {
    ui.spinner('Booting').fail('boot failed (exit 7).')
  } finally {
    console.error = orig
  }
  assert.ok(errs.some((l) => l.includes('boot failed (exit 7).')))
})
