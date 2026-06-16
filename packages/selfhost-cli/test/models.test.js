import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { pullOne } from '../lib/models.js'

test('pullOne scopes compose env to the install dir', async () => {
  const calls = []
  const child = new EventEmitter()
  const spawnImpl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts })
    queueMicrotask(() => child.emit('exit', 0))
    return child
  }
  const composeEnvImpl = (dir) => ({ scopedDir: dir })

  const ok = await pullOne('/tmp/con264-selfhost', 'qwen2.5:1.5b', { spawnImpl, composeEnvImpl })

  assert.equal(ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].cmd, 'docker')
  assert.deepEqual(calls[0].opts.env, { scopedDir: '/tmp/con264-selfhost' })
  assert.deepEqual(calls[0].args.slice(-4), ['-T', 'ollama', 'ollama', 'pull', 'qwen2.5:1.5b'].slice(-4))
})
