import test from 'node:test'
import assert from 'node:assert/strict'
import { renameWithRetry, renameWithRetrySync } from '../src/atomic-replace.mjs'

const transient = code => Object.assign(new Error(`injected ${code}`), { code })

test('a transient Windows sharing violation is retried and then succeeds', async () => {
  const calls = []
  const waits = []
  const result = await renameWithRetry('from', 'to', {
    wait: async attempt => { waits.push(attempt) },
    rename: async (from, to) => {
      calls.push([from, to])
      if (calls.length < 3) throw transient(calls.length === 1 ? 'EBUSY' : 'EACCES')
      return 'renamed'
    },
  })
  assert.equal(result, 'renamed')
  assert.equal(calls.length, 3)
  assert.deepEqual(waits, [1, 2])
})

test('a permanent failure keeps its code and is never retried past the bound', async () => {
  let attempts = 0
  await assert.rejects(
    renameWithRetry('from', 'to', {
      wait: async () => {},
      rename: async () => { attempts += 1; throw transient('ENOENT') },
    }),
    error => error.code === 'ENOENT',
  )
  assert.equal(attempts, 1)
  attempts = 0
  await assert.rejects(
    renameWithRetry('from', 'to', {
      wait: async () => {},
      rename: async () => { attempts += 1; throw transient('EBUSY') },
    }),
    error => error.code === 'EBUSY',
  )
  assert.equal(attempts, 3)
})

test('the synchronous variant retries the same transient set', () => {
  let attempts = 0
  const result = renameWithRetrySync('from', 'to', {
    rename: (from, to) => {
      attempts += 1
      if (attempts < 3) throw transient('EPERM')
      return `${from}->${to}`
    },
  })
  assert.equal(result, 'from->to')
  assert.equal(attempts, 3)
  assert.throws(
    () => renameWithRetrySync('from', 'to', { rename: () => { throw transient('EXDEV') } }),
    error => error.code === 'EXDEV',
  )
})