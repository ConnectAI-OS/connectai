// Unit tests for the pre-flight gate, with injected probes (no real Docker needed).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runPreflight } from '../lib/preflight.js'

const GB = 1024 ** 3

// Build an exec stub from a map of "cmd arg0 arg1..." -> ok boolean.
function execStub(map) {
  return (cmd, args) => ({ ok: map[`${cmd} ${args.join(' ')}`] ?? false, out: '' })
}

const happy = {
  'docker --version': true,
  'docker info': true,
  'docker compose version': true,
}

test('passes when docker + daemon + compose v2 are all present', () => {
  const r = runPreflight('/tmp', {
    exec: execStub(happy),
    totalmem: () => 16 * GB,
    diskFreeBytes: () => 50 * GB,
  })
  assert.equal(r.ok, true)
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.warnings, [])
})

test('hard-fails (and short-circuits) when docker is missing', () => {
  const r = runPreflight('/tmp', {
    exec: execStub({}),
    totalmem: () => 16 * GB,
    diskFreeBytes: () => 50 * GB,
  })
  assert.equal(r.ok, false)
  assert.equal(r.errors.length, 1)
  assert.match(r.errors[0], /Docker is not installed/)
})

test('hard-fails when the daemon is down', () => {
  const r = runPreflight('/tmp', {
    exec: execStub({ 'docker --version': true, 'docker compose version': true }),
    totalmem: () => 16 * GB,
    diskFreeBytes: () => 50 * GB,
  })
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => /daemon is not running/.test(e)))
})

test('hard-fails when compose v2 is absent', () => {
  const r = runPreflight('/tmp', {
    exec: execStub({ 'docker --version': true, 'docker info': true }),
    totalmem: () => 16 * GB,
    diskFreeBytes: () => 50 * GB,
  })
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => /Compose v2 is not available/.test(e)))
})

test('low RAM and low disk WARN but do not block (advisory only)', () => {
  const r = runPreflight('/tmp', {
    exec: execStub(happy),
    totalmem: () => 4 * GB,
    diskFreeBytes: () => 3 * GB,
  })
  assert.equal(r.ok, true) // still ok
  assert.equal(r.warnings.length, 2)
  assert.ok(r.warnings.some((w) => /GB RAM/.test(w)))
  assert.ok(r.warnings.some((w) => /GB free/.test(w)))
})
