/**
 * Pure preview transport/sandbox decision policy and bounded LRU keep-alive
 * frame pool for plugin UI panels, interactive prototype previews, and HTML
 * export previews.
 *
 * Fail-closed security invariant:
 * - Default preview mode is an opaque sandbox without `allow-same-origin`.
 * - Escalation to `powered-isolated` occurs only when the host explicitly
 *   permits it AND the source genuinely requires `SharedArrayBuffer` or a
 *   Web Worker (`new Worker` / `new SharedWorker` / `importScripts`).
 * - Keep-alive pool bounds total live frames to a host-owned ceiling and
 *   suspends motion/activity flags whenever a frame is parked.
 */

export const DEFAULT_KEEP_ALIVE_POOL_SIZE = 5

export type PreviewTransport = 'url-load' | 'srcdoc-inline' | 'powered-isolated'

export interface PreviewTransportInput {
  readonly mode: 'preview' | 'source'
  readonly source: string
  readonly hostBridgeRequired?: boolean
  readonly forceInline?: boolean
  readonly allowPoweredIsolation?: boolean
  readonly urlHasSandboxGuard?: boolean
  readonly urlHasFocusGuard?: boolean
  readonly urlHasRedirectGuard?: boolean
  readonly projectRootAssetRefs?: boolean
}

export interface PreviewTransportDecision {
  readonly transport: PreviewTransport
  readonly reasons: readonly string[]
  readonly sandboxFlags: readonly string[]
}

export function needsSandboxStorageShim(source: string): boolean {
  if (!source) return false
  if (/\b(?:localStorage|sessionStorage)\b/.test(source)) return true
  if (/<script\b[^>]*\btype\s*=\s*["']?text\/babel["']?/i.test(source)) return true
  if (/<script\b[^>]*\bsrc\s*=/i.test(source)) return true
  return false
}

export function needsFocusGuard(source: string): boolean {
  if (!source) return false
  if (/\.\s*focus\s*\(/i.test(source)) return true
  if (/\bautofocus\b/i.test(source)) return true
  if (/<script\b[^>]*\bsrc\s*=/i.test(source)) return true
  return false
}

export function needsRedirectGuard(source: string): boolean {
  if (!source) return false
  if (/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?/i.test(source)) return true
  if (/\blocation\s*\.\s*(?:reload|replace|assign)\s*\(/i.test(source)) return true
  return false
}

export function needsPoweredIsolation(source: string): boolean {
  if (!source) return false
  if (/\bSharedArrayBuffer\b/.test(source)) return true
  if (/\bnew\s+(?:Worker|SharedWorker)\s*\(/.test(source)) return true
  if (/\bimportScripts\s*\(/.test(source)) return true
  return false
}

/**
 * Pure, deterministic transport & sandbox policy decision for HTML/prototype
 * preview frames. Never derived from caller authority overrides.
 */
export function decidePreviewTransport(input: PreviewTransportInput): PreviewTransportDecision {
  const reasons: string[] = []
  if (input.mode !== 'preview') {
    return { transport: 'srcdoc-inline', reasons: ['source-view'], sandboxFlags: ['allow-scripts'] }
  }
  if (input.allowPoweredIsolation === true && needsPoweredIsolation(input.source)) {
    return {
      transport: 'powered-isolated',
      reasons: ['requires-cross-origin-isolation'],
      sandboxFlags: ['allow-scripts', 'allow-same-origin'],
    }
  }
  if (input.forceInline) reasons.push('force-inline')
  if (input.hostBridgeRequired) reasons.push('host-bridge-required')
  if (input.projectRootAssetRefs) reasons.push('project-root-asset-refs')
  if (needsSandboxStorageShim(input.source) && !input.urlHasSandboxGuard) reasons.push('sandbox-storage-shim')
  if (needsFocusGuard(input.source) && !input.urlHasFocusGuard) reasons.push('focus-guard')
  if (needsRedirectGuard(input.source) && !input.urlHasRedirectGuard) reasons.push('redirect-guard')

  if (reasons.length > 0) {
    return {
      transport: 'srcdoc-inline',
      reasons,
      sandboxFlags: ['allow-scripts'],
    }
  }
  return {
    transport: 'url-load',
    reasons: ['direct-url-eligible'],
    sandboxFlags: ['allow-scripts'],
  }
}

export interface KeepAliveSurface {
  setActive(active: boolean): void
  setMotionActive(active: boolean): void
  destroy(): void
}

export interface KeepAlivePoolEntry<T extends KeepAliveSurface> {
  readonly key: string
  readonly scope: string
  readonly surface: T
  lastUsedAt: number
}

export interface PreviewKeepAlivePool<T extends KeepAliveSurface> {
  attach(scope: string, id: string, create: () => T): { key: string; surface: T; reused: boolean }
  release(key: string): void
  evict(key: string): boolean
  evictScope(scope: string, options?: { includeActive?: boolean }): number
  subscribe(key: string, listener: () => void): () => void
  revision(key: string): number
  stats(): { total: number; active: number; parked: number; maxEntries: number }
  disposeAll(): void
}

export function previewKeepAliveKey(scope: string, id: string): string {
  return `${scope}\0${id}`
}

export function createPreviewKeepAlivePool<T extends KeepAliveSurface>(
  maxEntries = DEFAULT_KEEP_ALIVE_POOL_SIZE,
  now: () => number = () => Date.now(),
): PreviewKeepAlivePool<T> {
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 32) {
    throw new RangeError(`Invalid keep-alive pool maxEntries: ${maxEntries}`)
  }

  const entries = new Map<string, KeepAlivePoolEntry<T>>()
  const activeKeys = new Set<string>()
  const revisions = new Map<string, number>()
  const listeners = new Map<string, Set<() => void>>()
  let seq = 0

  function bumpRevision(key: string) {
    revisions.set(key, (revisions.get(key) ?? 0) + 1)
    const subs = listeners.get(key)
    if (subs) for (const fn of subs) fn()
  }

  function removeEntry(key: string): boolean {
    const entry = entries.get(key)
    if (!entry) return false
    const wasActive = activeKeys.has(key)
    entry.surface.setMotionActive(false)
    entry.surface.setActive(false)
    entry.surface.destroy()
    entries.delete(key)
    activeKeys.delete(key)
    if (wasActive) bumpRevision(key)
    if (!listeners.has(key)) revisions.delete(key)
    return true
  }

  function enforceLimit() {
    if (entries.size <= maxEntries) return
    const parked = [...entries.values()]
      .filter(entry => !activeKeys.has(entry.key))
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt)
    while (entries.size > maxEntries && parked.length > 0) {
      const victim = parked.shift()
      if (!victim) break
      removeEntry(victim.key)
    }
  }

  return {
    attach(scope, id, create) {
      const key = previewKeepAliveKey(scope, id)
      let entry = entries.get(key)
      let reused = true
      if (!entry) {
        reused = false
        entry = { key, scope, surface: create(), lastUsedAt: 0 }
        entries.set(key, entry)
      }
      entry.lastUsedAt = now() * 1000 + (++seq % 1000)
      activeKeys.add(key)
      entry.surface.setActive(true)
      entry.surface.setMotionActive(true)
      enforceLimit()
      return { key, surface: entry.surface, reused }
    },

    release(key) {
      activeKeys.delete(key)
      const entry = entries.get(key)
      if (entry) {
        entry.surface.setMotionActive(false)
        entry.surface.setActive(false)
      }
      enforceLimit()
    },

    evict(key) {
      return removeEntry(key)
    },

    evictScope(scope, options) {
      let removed = 0
      for (const entry of [...entries.values()]) {
        if (entry.scope !== scope) continue
        if (!options?.includeActive && activeKeys.has(entry.key)) continue
        if (removeEntry(entry.key)) removed += 1
      }
      return removed
    },

    subscribe(key, listener) {
      let set = listeners.get(key)
      if (!set) {
        set = new Set()
        listeners.set(key, set)
      }
      set.add(listener)
      return () => {
        set!.delete(listener)
        if (set!.size === 0) {
          listeners.delete(key)
          if (!entries.has(key)) revisions.delete(key)
        }
      }
    },

    revision(key) {
      return revisions.get(key) ?? 0
    },

    stats() {
      return {
        total: entries.size,
        active: activeKeys.size,
        parked: Math.max(0, entries.size - activeKeys.size),
        maxEntries,
      }
    },

    disposeAll() {
      for (const key of [...entries.keys()]) removeEntry(key)
    },
  }
}
