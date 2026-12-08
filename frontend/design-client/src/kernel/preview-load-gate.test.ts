import { describe, expect, it } from 'vitest'
import {
  BACKGROUND_PREVIEW_BUDGET,
  DEFAULT_PREVIEW_RETAIN_BUFFER,
  FOREGROUND_PREVIEW_BUDGET,
  createDualLanePreviewGate,
  createPreviewRetainPool,
  createTriStateResolver,
  type TriStateOutcome,
} from './preview-load-gate'

describe('createDualLanePreviewGate', () => {
  it('enforces independent host-owned budgets per lane', () => {
    const gate = createDualLanePreviewGate({ backgroundBudget: 2, foregroundBudget: 1 })
    const bg1 = gate.createTicket('background')
    const bg2 = gate.createTicket('background')
    const bg3 = gate.createTicket('background')
    const fg1 = gate.createTicket('foreground')
    const fg2 = gate.createTicket('foreground')

    expect(bg1.request()).toBe('granted')
    expect(bg2.request()).toBe('granted')
    expect(bg3.request()).toBe('queued')
    expect(fg1.request()).toBe('granted')
    expect(fg2.request()).toBe('queued')

    expect(gate.stats('background')).toEqual({
      lane: 'background',
      budget: 2,
      loading: 2,
      queued: 1,
      suspended: false,
    })
    expect(gate.stats('foreground')).toEqual({
      lane: 'foreground',
      budget: 1,
      loading: 1,
      queued: 1,
      suspended: false,
    })

    // Settling bg1 drains bg3 immediately without touching foreground.
    bg1.settle()
    expect(bg1.phase()).toBe('settled')
    expect(bg3.phase()).toBe('granted')
    expect(fg2.phase()).toBe('queued')

    // Releasing fg1 drains fg2.
    fg1.release()
    expect(fg2.phase()).toBe('granted')
  })

  it('reclaims un-settled background grants on suspend and resumes them ahead of tail work', () => {
    const gate = createDualLanePreviewGate({ backgroundBudget: 2, foregroundBudget: 2 })
    const transitions: string[] = []
    const settledBg = gate.createTicket('background', p => transitions.push(`s:${p}`))
    const activeBg = gate.createTicket('background', p => transitions.push(`a:${p}`))
    const queuedBg = gate.createTicket('background', p => transitions.push(`q:${p}`))
    const fg = gate.createTicket('foreground')

    expect(settledBg.request()).toBe('granted')
    settledBg.settle()
    expect(activeBg.request()).toBe('granted')
    const activeBg2 = gate.createTicket('background')
    expect(activeBg2.request()).toBe('granted')
    expect(queuedBg.request()).toBe('queued')
    expect(fg.request()).toBe('granted')

    gate.suspendBackground()
    expect(gate.stats('background').suspended).toBe(true)
    expect(gate.stats('background').loading).toBe(0)
    // Already-settled background item stays settled; in-flight grants are reclaimed.
    expect(settledBg.phase()).toBe('settled')
    expect(activeBg.phase()).toBe('queued')
    expect(activeBg2.phase()).toBe('queued')
    expect(queuedBg.phase()).toBe('queued')
    // Foreground lane is never suspended.
    expect(fg.phase()).toBe('granted')
    expect(gate.stats('foreground').suspended).toBe(false)

    // Requests while suspended stay queued.
    const lateBg = gate.createTicket('background')
    expect(lateBg.request()).toBe('queued')

    // On resume, previously reclaimed grants come back before queued tail work.
    gate.resumeBackground()
    expect(activeBg.phase()).toBe('granted')
    expect(activeBg2.phase()).toBe('granted')
    expect(queuedBg.phase()).toBe('queued')
    expect(lateBg.phase()).toBe('queued')
    expect(transitions).toContain('a:queued')
  })

  it('rejects out-of-range host budgets fail-closed', () => {
    expect(() => createDualLanePreviewGate({ backgroundBudget: 0 })).toThrow(RangeError)
    expect(() => createDualLanePreviewGate({ foregroundBudget: -1 })).toThrow(RangeError)
    expect(() => createDualLanePreviewGate({ backgroundBudget: 65 })).toThrow(RangeError)
    expect(() => createDualLanePreviewGate({ foregroundBudget: 1.5 })).toThrow(RangeError)
    expect(BACKGROUND_PREVIEW_BUDGET).toBe(6)
    expect(FOREGROUND_PREVIEW_BUDGET).toBe(4)
  })
})

describe('createPreviewRetainPool', () => {
  it('pins all visible cards and evicts only oldest off-screen cards beyond retainBuffer', () => {
    let clock = 100
    const pool = createPreviewRetainPool(2, () => ++clock)

    // Pin 4 visible cards even though retainBuffer is 2.
    for (const key of ['a', 'b', 'c', 'd']) {
      expect(pool.setVisible(key, true)).toEqual([])
    }
    expect(pool.stats()).toEqual({ retained: 4, visible: 4, offscreen: 0, retainBuffer: 2 })

    // Move a, b off-screen: both retained inside buffer=2.
    expect(pool.setVisible('a', false)).toEqual([])
    expect(pool.setVisible('b', false)).toEqual([])
    expect(pool.isRetained('a')).toBe(true)
    expect(pool.isRetained('b')).toBe(true)

    // Move c off-screen: oldest off-screen ('a') must be evicted.
    expect(pool.setVisible('c', false)).toEqual(['a'])
    expect(pool.isRetained('a')).toBe(false)
    expect(pool.isRetained('b')).toBe(true)
    expect(pool.isRetained('c')).toBe(true)
    expect(pool.isRetained('d')).toBe(true)

    // Re-seeing 'b' refreshes its timestamp so 'c' gets evicted before 'b'.
    expect(pool.setVisible('b', true)).toEqual([])
    expect(pool.setVisible('b', false)).toEqual([])
    expect(pool.setVisible('d', false)).toEqual(['c'])
    expect(pool.isRetained('b')).toBe(true)
    expect(pool.isRetained('d')).toBe(true)
    expect(pool.isRetained('c')).toBe(false)
  })

  it('validates retainBuffer bounds', () => {
    expect(DEFAULT_PREVIEW_RETAIN_BUFFER).toBe(8)
    expect(() => createPreviewRetainPool(-1)).toThrow(RangeError)
    expect(() => createPreviewRetainPool(129)).toThrow(RangeError)
  })
})

describe('createTriStateResolver', () => {
  it('caches resolved and absent outcomes, never caches transient failures', async () => {
    const resolver = createTriStateResolver<string>(16)
    let calls = 0

    const r1 = await resolver.resolve('doc:1', async () => {
      calls += 1
      return { kind: 'resolved', value: 'thumb-1' }
    })
    const r2 = await resolver.resolve('doc:1', async () => {
      calls += 1
      return { kind: 'resolved', value: 'should-not-run' }
    })
    expect(r1).toEqual({ kind: 'resolved', value: 'thumb-1' })
    expect(r2).toEqual({ kind: 'resolved', value: 'thumb-1' })
    expect(calls).toBe(1)

    // Authoritative absent is cached until invalidated.
    let absentCalls = 0
    const a1 = await resolver.resolve('doc:empty', async () => {
      absentCalls += 1
      return { kind: 'absent' }
    })
    const a2 = await resolver.resolve('doc:empty', async () => {
      absentCalls += 1
      return { kind: 'resolved', value: 'late' }
    })
    expect(a1).toEqual({ kind: 'absent' })
    expect(a2).toEqual({ kind: 'absent' })
    expect(absentCalls).toBe(1)

    resolver.invalidate('doc:empty')
    const a3 = await resolver.resolve('doc:empty', async () => {
      absentCalls += 1
      return { kind: 'resolved', value: 'now-present' }
    })
    expect(a3).toEqual({ kind: 'resolved', value: 'now-present' })
    expect(absentCalls).toBe(2)

    // Transient failures and thrown exceptions are never cached.
    let transientCalls = 0
    const t1 = await resolver.resolve('doc:flaky', async () => {
      transientCalls += 1
      return { kind: 'transient' }
    })
    const t2 = await resolver.resolve('doc:flaky', async () => {
      transientCalls += 1
      throw new Error('disk busy')
    })
    const t3 = await resolver.resolve('doc:flaky', async () => {
      transientCalls += 1
      return { kind: 'resolved', value: 'recovered' }
    })
    expect(t1).toEqual({ kind: 'transient' })
    expect(t2).toEqual({ kind: 'transient' })
    expect(t3).toEqual({ kind: 'resolved', value: 'recovered' })
    expect(transientCalls).toBe(3)
  })

  it('coalesces concurrent waiters and only aborts shared fetch when all waiters abort', async () => {
    const resolver = createTriStateResolver<string>(16)
    let fetchCount = 0
    let innerAborted = false
    let finishFetch!: (outcome: TriStateOutcome<string>) => void

    const fetcher = (signal: AbortSignal) => {
      fetchCount += 1
      signal.addEventListener('abort', () => {
        innerAborted = true
      })
      return new Promise<TriStateOutcome<string>>((resolve) => {
        finishFetch = resolve
      })
    }

    const c1 = new AbortController()
    const c2 = new AbortController()
    const p1 = resolver.resolve('doc:shared', fetcher, c1.signal)
    const p2 = resolver.resolve('doc:shared', fetcher, c2.signal)
    expect(fetchCount).toBe(1)

    // Aborting only one waiter must NOT abort the shared in-flight request.
    c1.abort()
    expect(await p1).toEqual({ kind: 'transient' })
    expect(innerAborted).toBe(false)

    // Remaining waiter receives the resolved outcome and caches it.
    finishFetch({ kind: 'resolved', value: 'ok' })
    expect(await p2).toEqual({ kind: 'resolved', value: 'ok' })
    expect(innerAborted).toBe(false)
    expect(resolver.peek('doc:shared')).toEqual({ kind: 'resolved', value: 'ok' })
  })

  it('aborts shared fetch when the sole waiter aborts and does not poison cache', async () => {
    const resolver = createTriStateResolver<string>(16)
    let innerAborted = false
    const c = new AbortController()

    const p = resolver.resolve(
      'doc:abort-me',
      (signal) =>
        new Promise<TriStateOutcome<string>>((resolve) => {
          signal.addEventListener('abort', () => {
            innerAborted = true
            resolve({ kind: 'transient' })
          })
        }),
      c.signal,
    )
    c.abort()
    expect(await p).toEqual({ kind: 'transient' })
    expect(innerAborted).toBe(true)
    expect(resolver.peek('doc:abort-me')).toBeUndefined()
  })

  it('enforces LRU maxEntries cap and supports prefix invalidation', async () => {
    const resolver = createTriStateResolver<number>(2)
    await resolver.resolve('projA:1', async () => ({ kind: 'resolved', value: 1 }))
    await resolver.resolve('projA:2', async () => ({ kind: 'resolved', value: 2 }))
    // Touch projA:1 so projA:2 becomes LRU.
    await resolver.resolve('projA:1', async () => ({ kind: 'resolved', value: 999 }))
    await resolver.resolve('projB:1', async () => ({ kind: 'resolved', value: 3 }))

    expect(resolver.peek('projA:1')).toEqual({ kind: 'resolved', value: 1 })
    expect(resolver.peek('projA:2')).toBeUndefined()
    expect(resolver.peek('projB:1')).toEqual({ kind: 'resolved', value: 3 })

    resolver.invalidatePrefix('projA:')
    expect(resolver.peek('projA:1')).toBeUndefined()
    expect(resolver.peek('projB:1')).toEqual({ kind: 'resolved', value: 3 })
    expect(() => createTriStateResolver(0)).toThrow(RangeError)
  })
})
