import { describe, expect, it } from 'vitest'
import {
  DEFAULT_KEEP_ALIVE_POOL_SIZE,
  createPreviewKeepAlivePool,
  decidePreviewTransport,
  needsFocusGuard,
  needsPoweredIsolation,
  needsRedirectGuard,
  needsSandboxStorageShim,
  type KeepAliveSurface,
} from './preview-surface-policy'

function createStubSurface() {
  const state = { active: false, motionActive: false, destroyed: false }
  const surface: KeepAliveSurface = {
    setActive(v) {
      state.active = v
    },
    setMotionActive(v) {
      state.motionActive = v
    },
    destroy() {
      state.destroyed = true
    },
  }
  return { surface, state }
}

describe('decidePreviewTransport (fail-closed sandbox policy)', () => {
  it('defaults to opaque url-load without allow-same-origin for clean preview sources', () => {
    const decision = decidePreviewTransport({
      mode: 'preview',
      source: '<div><h1>Hello</h1></div>',
    })
    expect(decision.transport).toBe('url-load')
    expect(decision.sandboxFlags).toEqual(['allow-scripts'])
    expect(decision.sandboxFlags).not.toContain('allow-same-origin')
  })

  it('switches to srcdoc-inline when storage, focus, redirect, or host bridge guards are required', () => {
    expect(needsSandboxStorageShim('<script>localStorage.getItem("k")</script>')).toBe(true)
    expect(needsFocusGuard('<input autofocus />')).toBe(true)
    expect(needsRedirectGuard('<meta http-equiv="refresh" content="0;url=https://evil.example">')).toBe(true)

    const decision = decidePreviewTransport({
      mode: 'preview',
      source: '<input autofocus /><script>localStorage.setItem("a","b"); location.reload();</script>',
    })
    expect(decision.transport).toBe('srcdoc-inline')
    expect(decision.reasons).toEqual(['sandbox-storage-shim', 'focus-guard', 'redirect-guard'])
    expect(decision.sandboxFlags).toEqual(['allow-scripts'])
  })

  it('never escalates to powered-isolated unless host explicitly sets allowPoweredIsolation', () => {
    const workerSource = '<script>const sab = new SharedArrayBuffer(16); new Worker("w.js")</script>'
    expect(needsPoweredIsolation(workerSource)).toBe(true)

    // Without host opt-in: fail closed (stays opaque sandbox without allow-same-origin).
    const denied = decidePreviewTransport({
      mode: 'preview',
      source: workerSource,
    })
    expect(denied.transport).not.toBe('powered-isolated')
    expect(denied.sandboxFlags).not.toContain('allow-same-origin')

    // With explicit host opt-in + genuine SAB/Worker usage: grants powered-isolated.
    const granted = decidePreviewTransport({
      mode: 'preview',
      source: workerSource,
      allowPoweredIsolation: true,
    })
    expect(granted.transport).toBe('powered-isolated')
    expect(granted.sandboxFlags).toEqual(['allow-scripts', 'allow-same-origin'])

    // Host opt-in alone does NOT escalate ordinary sources that do not need SAB/Worker.
    const ordinary = decidePreviewTransport({
      mode: 'preview',
      source: '<div>Static Card</div>',
      allowPoweredIsolation: true,
    })
    expect(ordinary.transport).toBe('url-load')
    expect(ordinary.sandboxFlags).toEqual(['allow-scripts'])
  })
})

describe('createPreviewKeepAlivePool', () => {
  it('reuses parked surfaces, suspends motion on release, and evicts oldest parked entries first', () => {
    let clock = 10
    const pool = createPreviewKeepAlivePool<KeepAliveSurface>(2, () => ++clock)
    const created = new Map<string, ReturnType<typeof createStubSurface>>()
    const make = (id: string) => () => {
      const stub = createStubSurface()
      created.set(id, stub)
      return stub.surface
    }

    const a = pool.attach('doc-1', 'p1', make('p1'))
    expect(a.reused).toBe(false)
    expect(created.get('p1')!.state).toEqual({ active: true, motionActive: true, destroyed: false })

    // Releasing parks the surface and halts motion without destroying it.
    pool.release(a.key)
    expect(created.get('p1')!.state).toEqual({ active: false, motionActive: false, destroyed: false })

    // Re-attaching reuses the live surface.
    const a2 = pool.attach('doc-1', 'p1', make('p1-new'))
    expect(a2.reused).toBe(true)
    expect(a2.surface).toBe(a.surface)
    pool.release(a2.key)

    // Attach p2 & park, then attach p3 -> pool limit=2 evicts oldest parked ('p1').
    const b = pool.attach('doc-1', 'p2', make('p2'))
    pool.release(b.key)
    const c = pool.attach('doc-1', 'p3', make('p3'))
    expect(c.reused).toBe(false)
    expect(created.get('p1')!.state.destroyed).toBe(true)
    expect(created.get('p2')!.state.destroyed).toBe(false)
    expect(created.get('p3')!.state.destroyed).toBe(false)
    expect(pool.stats()).toEqual({ total: 2, active: 1, parked: 1, maxEntries: 2 })
  })

  it('notifies subscribers on active eviction and respects evictScope includeActive flag', () => {
    const pool = createPreviewKeepAlivePool<KeepAliveSurface>(DEFAULT_KEEP_ALIVE_POOL_SIZE)
    const active = pool.attach('proj-A', '1', () => createStubSurface().surface)
    const parked = pool.attach('proj-A', '2', () => createStubSurface().surface)
    const other = pool.attach('proj-B', '1', () => createStubSurface().surface)
    pool.release(parked.key)
    pool.release(other.key)

    let notified = 0
    const unsub = pool.subscribe(active.key, () => {
      notified += 1
    })

    // Default evictScope skips active frames.
    expect(pool.evictScope('proj-A')).toBe(1)
    expect(notified).toBe(0)
    expect(pool.revision(active.key)).toBe(0)

    // Evicting active frame bumps revision and notifies subscribers.
    expect(pool.evictScope('proj-A', { includeActive: true })).toBe(1)
    expect(notified).toBe(1)
    expect(pool.revision(active.key)).toBe(1)
    unsub()

    pool.disposeAll()
    expect(pool.stats()).toEqual({ total: 0, active: 0, parked: 0, maxEntries: DEFAULT_KEEP_ALIVE_POOL_SIZE })
    expect(() => createPreviewKeepAlivePool(0)).toThrow(RangeError)
  })
})
