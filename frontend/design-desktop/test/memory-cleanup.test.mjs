import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createElectronMemoryCleaner } from '../src/memory-cleanup.mjs'

test('Electron memory cleaner reclaims caches, sampler worker, large-doc scenes, and notifies renderer on manual/suspend/minimize', async () => {
  const events = []
  const powerMonitor = new EventEmitter()
  const win = new EventEmitter()
  win.isDestroyed = () => false

  const session = {
    async clearCache() { events.push('clearCache') },
    async clearCodeCaches() { events.push('clearCodeCaches') },
  }
  const cleaner = createElectronMemoryCleaner({
    getWindow: () => win,
    getSession: () => session,
    closeSourceBitmapSampler: async () => { events.push('closeSampler') },
    trimLargeDocuments: async () => { events.push('trimLargeDocs') },
    disposeLargeDocuments: async () => { events.push('disposeLargeDocs') },
    disposeSketchSessions: async () => { events.push('disposeSketch') },
    notifyRenderer: (reason) => { events.push(`notify:${reason}`) },
    powerMonitor,
    idleDelayMs: 5,
    runGc: () => { events.push('gc') },
  })

  const waitFor = async (predicate, timeoutMs = 1000) => {
    const deadline = Date.now() + timeoutMs
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for condition')
      await new Promise(r => setTimeout(r, 10))
    }
  }

  const detach = cleaner.attachWindow(win)

  // Manual reclaim runs immediately and non-destructively
  const res = await cleaner.reclaim('manual')
  assert.equal(res.status, 'ok')
  assert.equal(res.reason, 'manual')
  assert.ok(events.includes('clearCache'))
  // Negative control: the V8 bytecode cache survives every reclaim reason, so
  // ordinary app switching never pays a full re-parse/re-compile.
  assert.equal(events.includes('clearCodeCaches'), false)
  assert.ok(events.includes('closeSampler'))
  assert.ok(events.includes('trimLargeDocs'))
  assert.ok(events.includes('notify:manual'))
  assert.ok(events.includes('gc'))
  assert.equal(events.includes('disposeLargeDocs'), false)

  // Minimize followed quickly by restore cancels scheduled reclaim
  events.length = 0
  win.emit('minimize')
  win.emit('restore')
  await new Promise(r => setTimeout(r, 30))
  assert.equal(events.length, 0)

  // Minimize without restore triggers idle reclaim
  win.emit('minimize')
  await waitFor(() => events.includes('notify:window-minimize'))
  assert.ok(events.includes('clearCache'))
  assert.equal(events.includes('clearCodeCaches'), false)

  // System suspend triggers immediate reclaim
  events.length = 0
  powerMonitor.emit('suspend')
  await waitFor(() => events.includes('notify:power-suspend'))
  assert.equal(events.includes('clearCodeCaches'), false)

  // Window closed triggers destructive cleanup (disposes large-doc + sketch sessions) without notifying dead renderer
  events.length = 0
  await cleaner.onWindowClosed()
  assert.ok(events.includes('disposeLargeDocs'))
  assert.ok(events.includes('disposeSketch'))
  assert.ok(events.includes('closeSampler'))
  assert.equal(events.some(e => e.startsWith('notify:')), false)
  assert.equal(events.includes('clearCodeCaches'), false)

  // Dispose unregisters powerMonitor listeners and cleans up
  detach()
  await cleaner.dispose()
  assert.equal(powerMonitor.listenerCount('suspend'), 0)
  assert.equal(powerMonitor.listenerCount('lock-screen'), 0)
})

test('Electron memory cleaner tolerates individual subsystem errors without failing overall reclaim', async () => {
  let notified = false
  const reported = []
  const cleaner = createElectronMemoryCleaner({
    getWindow: () => ({ isDestroyed: () => false }),
    getSession: () => ({
      async clearCache() { throw new Error('cache locked') },
      async clearCodeCaches() { throw new Error('code cache unavailable') },
    }),
    closeSourceBitmapSampler: async () => { throw new Error('sampler terminated') },
    notifyRenderer: () => { notified = true },
    reportError: operation => { reported.push(operation) },
  })
  const result = await cleaner.reclaim('manual')
  assert.equal(result.status, 'ok')
  assert.equal(notified, true)
  assert.deepEqual(new Set(reported), new Set(['memory-cache-clear', 'memory-sampler-close']))
  await cleaner.dispose()
})

test('Electron memory cleaner serializes destructive cleanup after ordinary reclaim', async () => {
  const events = []
  const reported = []
  let releaseTrim
  const cleaner = createElectronMemoryCleaner({
    getWindow: () => ({ isDestroyed: () => false }),
    getSession: () => ({ clearCache: async () => { events.push('cache') } }),
    closeSourceBitmapSampler: async () => { events.push('sampler') },
    trimLargeDocuments: async () => {
      events.push('trim:start')
      await new Promise(resolve => { releaseTrim = resolve })
      events.push('trim:end')
      throw new Error('trim failed')
    },
    disposeLargeDocuments: async () => { events.push('dispose:large') },
    disposeSketchSessions: async () => { events.push('dispose:sketch') },
    notifyRenderer: reason => { events.push(`notify:${reason}`) },
    reportError: operation => { reported.push(operation) },
  })
  const ordinary = cleaner.reclaim('manual')
  await new Promise(resolve => setImmediate(resolve))
  const closing = cleaner.onWindowClosed()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(events.includes('dispose:large'), false)
  assert.equal(events.includes('dispose:sketch'), false)
  releaseTrim()
  await Promise.all([ordinary, closing])
  assert.ok(events.indexOf('trim:end') < events.indexOf('dispose:large'))
  assert.ok(events.indexOf('trim:end') < events.indexOf('dispose:sketch'))
  assert.deepEqual(reported, ['memory-large-document-trim'])
  await cleaner.dispose()
})

test('dispose suppresses pending callbacks and separate windows own their idle timers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const left = new EventEmitter(), right = new EventEmitter()
  const barrier = Promise.withResolvers()
  const notifications = []
  let trims = 0
  const cleaner = createElectronMemoryCleaner({
    getWindow: () => left, idleDelayMs: 5,
    trimLargeDocuments() { trims++; return barrier.promise },
    notifyRenderer: reason => notifications.push(reason),
  })
  cleaner.attachWindow(left)
  cleaner.attachWindow(right)
  left.emit('hide')
  right.emit('minimize')
  right.emit('focus')
  t.mock.timers.tick(5)
  assert.equal(trims, 1)
  const done = cleaner.dispose()
  barrier.resolve()
  await done
  assert.deepEqual(notifications, [])
  assert.equal(cleaner.stats.lastReason, 'shutdown')
})
