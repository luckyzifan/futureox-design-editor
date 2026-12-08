/**
 * Dual-lane concurrency gate, visibility-pinned LRU retain pool, and tri-state
 * cover/preview resolution pipeline with in-flight coalescing.
 *
 * Host-owned budgets govern concurrency (never document- or caller-derived):
 * - `background` lane: catalog/gallery thumbnails and project covers. Bounded
 *   to `BACKGROUND_PREVIEW_BUDGET` and suspendable whenever the user enters an
 *   active canvas so background work immediately yields GPU/IPC capacity.
 * - `foreground` lane: active workspace preview cards. Bounded to
 *   `FOREGROUND_PREVIEW_BUDGET`, never suspended by route switches.
 */

export const BACKGROUND_PREVIEW_BUDGET = 6
export const FOREGROUND_PREVIEW_BUDGET = 4
export const DEFAULT_PREVIEW_RETAIN_BUFFER = 8

export type PreviewLaneKind = 'background' | 'foreground'
export type PreviewSlotPhase = 'idle' | 'queued' | 'granted' | 'settled'

export interface PreviewLaneStats {
  readonly lane: PreviewLaneKind
  readonly budget: number
  readonly loading: number
  readonly queued: number
  readonly suspended: boolean
}

export interface PreviewLoadTicket {
  readonly lane: PreviewLaneKind
  phase(): PreviewSlotPhase
  request(): PreviewSlotPhase
  settle(): void
  release(): void
}

interface InternalSlot {
  phase: PreviewSlotPhase
  lane: InternalLane
  onPhaseChange?: (phase: PreviewSlotPhase) => void
}

interface InternalLane {
  readonly kind: PreviewLaneKind
  readonly budget: number
  loading: number
  suspended: boolean
  queue: InternalSlot[]
  slots: Set<InternalSlot>
}

export interface DualLanePreviewGate {
  createTicket(lane: PreviewLaneKind, onPhaseChange?: (phase: PreviewSlotPhase) => void): PreviewLoadTicket
  suspendBackground(): void
  resumeBackground(): void
  stats(lane: PreviewLaneKind): PreviewLaneStats
  reset(): void
}

function validateBudget(budget: number, label: string): number {
  if (!Number.isSafeInteger(budget) || budget < 1 || budget > 64) {
    throw new RangeError(`Invalid ${label} preview budget: ${budget}`)
  }
  return budget
}

export function createDualLanePreviewGate(options: {
  backgroundBudget?: number
  foregroundBudget?: number
} = {}): DualLanePreviewGate {
  const bgBudget = validateBudget(options.backgroundBudget ?? BACKGROUND_PREVIEW_BUDGET, 'background')
  const fgBudget = validateBudget(options.foregroundBudget ?? FOREGROUND_PREVIEW_BUDGET, 'foreground')

  const lanes: Record<PreviewLaneKind, InternalLane> = {
    background: { kind: 'background', budget: bgBudget, loading: 0, suspended: false, queue: [], slots: new Set() },
    foreground: { kind: 'foreground', budget: fgBudget, loading: 0, suspended: false, queue: [], slots: new Set() },
  }

  function removeFromQueue(lane: InternalLane, slot: InternalSlot): void {
    const idx = lane.queue.indexOf(slot)
    if (idx >= 0) lane.queue.splice(idx, 1)
  }

  function drain(lane: InternalLane): void {
    while (!lane.suspended && lane.loading < lane.budget && lane.queue.length > 0) {
      const slot = lane.queue.shift()!
      if (slot.phase !== 'queued') continue
      slot.phase = 'granted'
      lane.loading += 1
      slot.onPhaseChange?.('granted')
    }
  }

  return {
    createTicket(kind, onPhaseChange) {
      const lane = lanes[kind]
      const slot: InternalSlot = { phase: 'idle', lane, onPhaseChange }
      lane.slots.add(slot)

      return {
        lane: kind,
        phase: () => slot.phase,
        request() {
          if (slot.phase !== 'idle') return slot.phase
          slot.phase = 'queued'
          lane.queue.push(slot)
          drain(lane)
          if (slot.phase === 'queued') slot.onPhaseChange?.('queued')
          return slot.phase
        },
        settle() {
          if (slot.phase === 'granted') {
            lane.loading = Math.max(0, lane.loading - 1)
            slot.phase = 'settled'
            slot.onPhaseChange?.('settled')
            drain(lane)
          } else if (slot.phase === 'queued') {
            removeFromQueue(lane, slot)
            slot.phase = 'settled'
            slot.onPhaseChange?.('settled')
          }
        },
        release() {
          if (slot.phase === 'granted') {
            lane.loading = Math.max(0, lane.loading - 1)
          } else if (slot.phase === 'queued') {
            removeFromQueue(lane, slot)
          }
          slot.phase = 'idle'
          lane.slots.delete(slot)
          drain(lane)
        },
      }
    },

    suspendBackground() {
      const lane = lanes.background
      if (lane.suspended) return
      lane.suspended = true
      // Reclaim in-flight un-settled grants so the caller can unmount heavy
      // thumbnail frames while leaving already-settled snapshots untouched.
      const reclaimed: InternalSlot[] = []
      for (const slot of lane.slots) {
        if (slot.phase === 'granted') {
          slot.phase = 'queued'
          reclaimed.push(slot)
        }
      }
      lane.loading = 0
      if (reclaimed.length > 0) {
        // Place reclaimed slots at the front so they resume ahead of newer tail work.
        lane.queue.unshift(...reclaimed)
        for (const slot of reclaimed) slot.onPhaseChange?.('queued')
      }
    },

    resumeBackground() {
      const lane = lanes.background
      if (!lane.suspended) return
      lane.suspended = false
      drain(lane)
    },

    stats(kind) {
      const lane = lanes[kind]
      return {
        lane: lane.kind,
        budget: lane.budget,
        loading: lane.loading,
        queued: lane.queue.length,
        suspended: lane.suspended,
      }
    },

    reset() {
      for (const lane of Object.values(lanes)) {
        lane.loading = 0
        lane.suspended = false
        lane.queue.length = 0
        lane.slots.clear()
      }
    },
  }
}

/**
 * Visibility-pinned LRU retain pool for off-screen preview surfaces.
 *
 * Every currently visible item is pinned (never evicted, regardless of screen
 * size). Only off-screen items compete for `retainBuffer` slots, ordered by
 * most recent visibility timestamp so scrolling back one viewport never
 * triggers a cold reload storm.
 */
export interface PreviewRetainPool {
  setVisible(key: string, visible: boolean): string[]
  remove(key: string): void
  isRetained(key: string): boolean
  stats(): { retained: number; visible: number; offscreen: number; retainBuffer: number }
  clear(): void
}

export function createPreviewRetainPool(
  retainBuffer = DEFAULT_PREVIEW_RETAIN_BUFFER,
  now: () => number = () => Date.now(),
): PreviewRetainPool {
  if (!Number.isSafeInteger(retainBuffer) || retainBuffer < 0 || retainBuffer > 128) {
    throw new RangeError(`Invalid preview retainBuffer: ${retainBuffer}`)
  }
  const retained = new Set<string>()
  const visible = new Set<string>()
  const lastSeenAt = new Map<string, number>()
  let seq = 0

  function evictExcessOffscreen(): string[] {
    const offscreen: Array<{ key: string; ts: number }> = []
    for (const key of retained) {
      if (!visible.has(key)) {
        offscreen.push({ key, ts: lastSeenAt.get(key) ?? 0 })
      }
    }
    if (offscreen.length <= retainBuffer) return []
    offscreen.sort((a, b) => a.ts - b.ts)
    const evicted: string[] = []
    const dropCount = offscreen.length - retainBuffer
    for (let i = 0; i < dropCount; i++) {
      const key = offscreen[i].key
      retained.delete(key)
      lastSeenAt.delete(key)
      evicted.push(key)
    }
    return evicted
  }

  return {
    setVisible(key, isVisible) {
      const stamp = now() * 1000 + (++seq % 1000)
      if (isVisible) {
        visible.add(key)
        retained.add(key)
        lastSeenAt.set(key, stamp)
        return evictExcessOffscreen()
      }
      visible.delete(key)
      if (retained.has(key)) {
        lastSeenAt.set(key, stamp)
        return evictExcessOffscreen()
      }
      return []
    },

    remove(key) {
      visible.delete(key)
      retained.delete(key)
      lastSeenAt.delete(key)
    },

    isRetained(key) {
      return retained.has(key)
    },

    stats() {
      let offscreen = 0
      for (const key of retained) {
        if (!visible.has(key)) offscreen += 1
      }
      return {
        retained: retained.size,
        visible: visible.size,
        offscreen,
        retainBuffer,
      }
    },

    clear() {
      visible.clear()
      retained.clear()
      lastSeenAt.clear()
    },
  }
}

/**
 * Tri-state preview/cover resolution outcome:
 * - `resolved`: valid preview payload (cached until invalidated)
 * - `absent`: authoritative "no preview exists" (cached until revision changes)
 * - `transient`: aborted / I/O / busy failure (NEVER cached)
 */
export type TriStateOutcome<T> =
  | { readonly kind: 'resolved'; readonly value: T }
  | { readonly kind: 'absent' }
  | { readonly kind: 'transient' }

export interface TriStateResolver<T> {
  resolve(key: string, fetcher: (signal: AbortSignal) => Promise<TriStateOutcome<T>>, signal?: AbortSignal): Promise<TriStateOutcome<T>>
  peek(key: string): TriStateOutcome<T> | undefined
  invalidate(key: string): void
  invalidatePrefix(prefix: string): void
  stats(): { cached: number; inflight: number; maxEntries: number }
  clear(): void
}

export function createTriStateResolver<T>(maxEntries = 256): TriStateResolver<T> {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 4096) {
    throw new RangeError(`Invalid resolver maxEntries: ${maxEntries}`)
  }
  const cache = new Map<string, Exclude<TriStateOutcome<T>, { kind: 'transient' }>>()
  const inflight = new Map<string, {
    controller: AbortController
    waiters: number
    settled: boolean
    promise: Promise<TriStateOutcome<T>>
  }>()

  function remember(key: string, outcome: Exclude<TriStateOutcome<T>, { kind: 'transient' }>) {
    if (cache.has(key)) cache.delete(key)
    cache.set(key, outcome)
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value
      if (oldest === undefined) break
      cache.delete(oldest)
    }
  }

  return {
    async resolve(key, fetcher, signal) {
      if (signal?.aborted) return { kind: 'transient' }
      const cached = cache.get(key)
      if (cached) {
        // Refresh LRU order on hit.
        cache.delete(key)
        cache.set(key, cached)
        return cached
      }

      let active = inflight.get(key)
      if (!active) {
        const controller = new AbortController()
        const entry = {
          controller,
          waiters: 0,
          settled: false,
          promise: Promise.resolve<TriStateOutcome<T>>({ kind: 'transient' }),
        }
        inflight.set(key, entry)
        let rawPromise: Promise<TriStateOutcome<T>>
        try {
          rawPromise = Promise.resolve(fetcher(controller.signal))
        } catch {
          rawPromise = Promise.resolve<TriStateOutcome<T>>({ kind: 'transient' })
        }
        entry.promise = rawPromise
          .then((outcome): TriStateOutcome<T> => {
            if (controller.signal.aborted) return { kind: 'transient' }
            if (outcome.kind === 'resolved' || outcome.kind === 'absent') {
              remember(key, outcome)
              return outcome
            }
            return { kind: 'transient' }
          })
          .catch((): TriStateOutcome<T> => ({ kind: 'transient' }))
          .finally(() => {
            entry.settled = true
            if (inflight.get(key) === entry) inflight.delete(key)
          })
        active = entry
      }

      active.waiters += 1
      let detached = false
      const detach = () => {
        if (detached) return
        detached = true
        active!.waiters = Math.max(0, active!.waiters - 1)
        if (!active!.settled && active!.waiters === 0) active!.controller.abort()
      }

      if (!signal) {
        try {
          return await active.promise
        } finally {
          detach()
        }
      }

      return new Promise<TriStateOutcome<T>>((resolvePromise) => {
        const onAbort = () => {
          detach()
          resolvePromise({ kind: 'transient' })
        }
        if (signal.aborted) {
          onAbort()
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
        void active!.promise.then((outcome) => {
          signal.removeEventListener('abort', onAbort)
          detach()
          resolvePromise(signal.aborted ? { kind: 'transient' } : outcome)
        })
      })
    },

    peek(key) {
      return cache.get(key)
    },

    invalidate(key) {
      cache.delete(key)
      const active = inflight.get(key)
      if (active) {
        active.controller.abort()
        inflight.delete(key)
      }
    },

    invalidatePrefix(prefix) {
      for (const key of [...cache.keys()]) {
        if (key.startsWith(prefix)) cache.delete(key)
      }
      for (const [key, active] of [...inflight.entries()]) {
        if (key.startsWith(prefix)) {
          active.controller.abort()
          inflight.delete(key)
        }
      }
    },

    stats() {
      return { cached: cache.size, inflight: inflight.size, maxEntries }
    },

    clear() {
      cache.clear()
      for (const active of inflight.values()) active.controller.abort()
      inflight.clear()
    },
  }
}
