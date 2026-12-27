import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createDiagnosticStore } from '../src/diagnostic-store.mjs'
import {
  HOST_ERROR_LOG_FILENAME,
  createHostErrorReporter,
  parseHostErrorLog,
  readHostErrorLogSnapshot,
  writeHostErrorLogExport,
} from '../src/host-error-log.mjs'
import { createDesignMemoryHost } from '../src/memory-host.mjs'

async function tempDir(t, prefix) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), prefix)))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('#7797.7 memory-host rejects duplicate content and invalid category on update(), and search() clones cached items', async t => {
  const dir = await tempDir(t, 'fx-7797-mem-')
  const host = createDesignMemoryHost({ storePath: path.join(dir, 'design-memory.json') })

  const first = await host.add({ content: 'Primary brand blue is #2563EB', category: 'color', pinned: true })
  const second = await host.add({ content: 'Use 8pt grid spacing everywhere', category: 'layout' })
  assert.equal(first.status, 'ok')
  assert.equal(second.status, 'ok')

  // Duplicate content update fails closed
  const dup = await host.update({ id: second.item.id, content: 'Primary brand blue is #2563EB' })
  assert.equal(dup.status, 'error')
  assert.equal(dup.code, 'MEMORY_DUPLICATE')

  // Invalid category update fails closed without mutating stored category
  const badCat = await host.update({ id: second.item.id, category: 'invalid-cat' })
  assert.equal(badCat.status, 'error')
  assert.equal(badCat.code, 'MEMORY_INVALID_CATEGORY')

  // Same item updating its own metadata while keeping identical content still succeeds
  const selfKeep = await host.update({ id: second.item.id, content: 'Use 8pt grid spacing everywhere', pinned: true })
  assert.equal(selfKeep.status, 'ok')
  assert.equal(selfKeep.item.pinned, true)

  // search() (both empty and non-empty queries) returns cloned objects so external mutation cannot poison internal store
  const hitsQuery = await host.search({ query: 'brand blue', limit: 5 })
  assert.equal(hitsQuery.status, 'ok')
  assert.equal(hitsQuery.hits.length, 1)
  hitsQuery.hits[0].content = 'MUTATED_EXTERNALLY'

  const hitsEmpty = await host.search({ query: '', limit: 5 })
  assert.equal(hitsEmpty.status, 'ok')
  hitsEmpty.hits[0].content = 'MUTATED_EMPTY'

  const listed = await host.list()
  assert.equal(listed.status, 'ok')
  assert.ok(listed.items.every(item => !item.content.startsWith('MUTATED_')))
})

test('#7797.8 diagnostic-store strictly honors host-disabled after PERMISSION_DENIED on read or write', async () => {
  const denied = Object.assign(new Error('denied'), { code: 'PERMISSION_DENIED' })

  // Case A: read() returns PERMISSION_DENIED -> write() is never called even after record()/clear()/flush()
  let readDeniedWrites = 0
  const storeA = createDiagnosticStore({
    random: () => new Uint32Array([1, 2]),
    delay: 5,
    adapter: {
      read: () => { throw denied },
      write: () => { readDeniedWrites += 1; throw denied },
    },
  })
  await storeA.ready
  assert.equal(storeA.snapshot().status, 'host-disabled')
  storeA.record({ component: 'storage', code: 'STORAGE_ERROR' })
  assert.equal(storeA.snapshot().status, 'host-disabled')
  await storeA.flush()
  storeA.clear()
  assert.equal(storeA.snapshot().status, 'host-disabled')
  await storeA.flush()
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(readDeniedWrites, 0)
  assert.equal(storeA.snapshot().status, 'host-disabled')

  // Case B: write() returns PERMISSION_DENIED -> subsequent record()/clear()/flush() never call write() again
  let writeDeniedWrites = 0
  const storeB = createDiagnosticStore({
    random: () => new Uint32Array([3, 4]),
    delay: 5,
    adapter: {
      read: () => null,
      write: () => { writeDeniedWrites += 1; throw denied },
    },
  })
  await storeB.ready
  storeB.record({ component: 'storage', code: 'STORAGE_ERROR' })
  await storeB.flush()
  assert.equal(writeDeniedWrites, 1)
  assert.equal(storeB.snapshot().status, 'host-disabled')

  storeB.record({ component: 'runtime', code: 'TIMEOUT' })
  assert.equal(storeB.snapshot().status, 'host-disabled')
  await storeB.flush()
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(writeDeniedWrites, 1)
  assert.equal(storeB.snapshot().status, 'host-disabled')
})

test('#7797.9 diagnostic-store preserves pre-ready clear() and schedules flush for coalesced count updates', async () => {
  // 1. clear() before ready resolves must not resurrect prior records from adapter.read()
  let resolveRead
  let persisted
  const store = createDiagnosticStore({
    random: () => new Uint32Array([5, 6]),
    delay: 5,
    adapter: {
      read: () => new Promise(resolve => { resolveRead = resolve }),
      write: raw => { persisted = JSON.parse(raw) },
    },
  })
  await new Promise(resolve => setImmediate(resolve))
  store.clear()
  resolveRead(JSON.stringify({
    schema: 1,
    dropped: 2,
    records: [{ time: 100, severity: 'error', component: 'import', code: 'INVALID_DATA' }],
  }))
  await store.ready
  assert.equal(store.snapshot().records.length, 0)
  assert.equal(store.snapshot().dropped, 0)
  await store.flush()
  assert.deepEqual(persisted.records, [])
  assert.equal(persisted.dropped, 0)

  // 2. Coalesced count inside throttle window schedules a timer and flushes after idle
  let clock = 10_000
  let writes = 0
  let latest
  const coalesced = createDiagnosticStore({
    random: () => new Uint32Array([7, 8]),
    now: () => clock,
    delay: 5,
    dedupeWindowMs: 5_000,
    coalesceAfter: 1,
    coalesceWriteIntervalMs: 30,
    adapter: {
      read: () => null,
      write: raw => { writes += 1; latest = JSON.parse(raw) },
    },
  })
  await coalesced.ready
  coalesced.record({ component: 'desktop', code: 'STORAGE_ERROR' })
  await coalesced.flush()
  assert.equal(writes, 1)
  assert.equal(latest.records[0].count, undefined)

  // Increment coalesced count within throttle window without calling flush()
  clock += 5
  coalesced.record({ component: 'desktop', code: 'STORAGE_ERROR' })
  assert.equal(coalesced.snapshot().records[0].count, 2)
  assert.equal(coalesced.snapshot().status, 'pending')

  // Idle wait past coalesceWriteIntervalMs flushes count: 2 automatically
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(writes, 2)
  assert.equal(latest.records[0].count, 2)
  assert.equal(coalesced.snapshot().status, 'saved')
})

test('#7797.10 readHostErrorLogSnapshot rejects world-writable directory and overly permissive log file', { skip: process.platform === 'win32' }, async t => {
  const root = await tempDir(t, 'fx-7797-hostlog-perm-')
  const dir = path.join(root, 'log')
  const report = createHostErrorReporter({ enabled: true, directory: dir, now: () => 500, sink: { warn() {}, error() {} } })
  report('window-state-save')
  assert.equal(readHostErrorLogSnapshot(dir, 1000).entries.length, 1)

  // World-writable directory (0o777) must fail closed
  await chmod(dir, 0o777)
  assert.throws(() => readHostErrorLogSnapshot(dir, 1000), /Unsafe host error log directory/)

  // Restore dir to 0o700, weaken file to 0o644 -> must also fail closed
  await chmod(dir, 0o700)
  await chmod(path.join(dir, HOST_ERROR_LOG_FILENAME), 0o644)
  assert.throws(() => readHostErrorLogSnapshot(dir, 1000), /Unsafe host error log/)
})

test('#7797.11 writeHostErrorLogExport rejects NaN/non-finite timestamps and parseHostErrorLog never outputs null/NaN time', async t => {
  const dir = await tempDir(t, 'fx-7797-hostlog-ts-')
  const payload = JSON.stringify({
    schema: 1,
    dropped: 0,
    entries: [{ time: 100, severity: 'error', operation: 'window-open', suppressed: 0 }],
  })

  for (const badNow of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, '1000']) {
    const outPath = path.join(dir, `bad-${String(badNow)}.json`)
    await assert.rejects(() => writeHostErrorLogExport(outPath, payload, badNow), /Invalid host error log export timestamp/)
    assert.equal(existsSync(outPath), false)
  }

  // parseHostErrorLog with NaN now still produces finite timestamps, never NaN/null
  const parsed = parseHostErrorLog(payload, Number.NaN)
  assert.equal(parsed.entries.length, 1)
  assert.equal(typeof parsed.entries[0].time, 'number')
  assert.equal(Number.isFinite(parsed.entries[0].time), true)

  // Valid timestamp export succeeds cleanly
  const validPath = path.join(dir, 'valid.json')
  const exported = await writeHostErrorLogExport(validPath, payload, 2000)
  assert.equal(exported.exportedAt, 2000)
  assert.equal(exported.entries[0].time, 100)
  assert.equal(existsSync(validPath), true)
})
