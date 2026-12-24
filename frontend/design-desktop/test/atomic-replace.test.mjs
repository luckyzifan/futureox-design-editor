import test from 'node:test'
import assert from 'node:assert/strict'
import { renameWithRetry, renameWithRetrySync } from '../src/atomic-replace.mjs'

const transient = code => Object.assign(new Error(`injected ${code}`), { code })

test('a transient Windows sharing violation is retried and then succeeds', async () => {
  const calls = []
  const waits = []
  const result = await renameWithRetry('from', 'to', {
    platform: 'win32',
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
      platform: 'win32',
      wait: async () => {},
      rename: async () => { attempts += 1; throw transient('ENOENT') },
    }),
    error => error.code === 'ENOENT',
  )
  assert.equal(attempts, 1)
  attempts = 0
  await assert.rejects(
    renameWithRetry('from', 'to', {
      platform: 'win32',
      wait: async () => {},
      rename: async () => { attempts += 1; throw transient('EBUSY') },
    }),
    error => error.code === 'EBUSY',
  )
  assert.equal(attempts, 10)
})

test('a writer that keeps losing to concurrent replacers is retried until they settle', async () => {
  // Sixteen diagnostic writers replace one file at once (#2635): every rename
  // the others beat is a transient access violation, not a failed write.
  let calls = 0
  const waits = []
  const result = await renameWithRetry('from', 'to', {
    platform: 'win32',
    wait: async attempt => { waits.push(attempt) },
    rename: async () => { if (++calls < 10) throw transient('EPERM'); return 'renamed' },
  })
  assert.equal(result, 'renamed')
  assert.equal(calls, 10)
  assert.deepEqual(waits, [1, 2, 3, 4, 5, 6, 7, 8, 9])
})

test('the synchronous variant retries the same transient set', () => {
  let attempts = 0
  const result = renameWithRetrySync('from', 'to', {
    platform: 'win32',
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
  // Tearing down only ever races other processes, so it keeps the short budget.
  let exhausted = 0
  assert.throws(
    () => renameWithRetrySync('from', 'to', { platform: 'win32', rename: () => { exhausted += 1; throw transient('EPERM') } }),
    error => error.code === 'EPERM',
  )
  assert.equal(exhausted, 3)
})

test('macOS rename failures are reported immediately', async () => {
  const error = transient('EACCES')
  await assert.rejects(renameWithRetry('from', 'to', {
    platform: 'darwin',
    rename: async () => { throw error },
    wait: async () => { throw new Error('Unexpected retry') },
  }), error)
  let calls = 0
  assert.throws(() => renameWithRetrySync('from', 'to', {
    platform: 'darwin',
    rename: () => { calls += 1; throw error },
  }), error)
  assert.equal(calls, 1)
})
