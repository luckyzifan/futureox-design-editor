import { serializeDocumentJson } from './document-compact-json'
/** Animation preview: eligibility, kernel bake handles, then playback state.
 * Wall-clock playback uses absolute elapsed time; accumulated frame steps are
 * capped at 1/30 second. Scrubbing settles to a committed or aborted state. */
import type { AnimationClip } from './animation'
import type { DesignDocument } from './model'
import { createAnimationBakeSession, kernelBakeRevision } from './kernel/bake-session'
import { clamp } from './shared/format-helpers'

// ---------------------------------------------------------------------------
// 1. Gate ladder
// ---------------------------------------------------------------------------

export type PlaybackFallbackReason =
  | 'jit_disabled'
  | 'legacy_required'
  | 'missing_source'
  | 'missing_prototype_lib'
  | 'materialization_failed'

export const PLAYBACK_FALLBACK_REASONS: readonly PlaybackFallbackReason[] = [
  'jit_disabled',
  'legacy_required',
  'missing_source',
  'missing_prototype_lib',
  'materialization_failed',
]

export type PlaybackGateInput = {
  clipId: string
  pageId: string
  /** Allow kernel playback for a clip with no changing keyframes. */
  transitionOverridesEnabled?: boolean
  /** Force playback through the accumulated-frame path. */
  disableJit?: boolean
}

export type PlaybackGateResult = {
  implementation: 'jit' | 'legacy'
  outcome: 'activated' | 'fallback'
  fallbackReason?: PlaybackFallbackReason
}

export type PlaybackGateDeps = {
  /** Whether the kernel is ready to create bake handles. */
  isKernelReady?: () => boolean
  bakeSource?: AnimationBakeSource
}

const clamp01 = (v: number) => (Number.isFinite(v) ? clamp(v, 0, 1) : 0)

export function clipHasMotion(clip: AnimationClip): boolean {
  return clip.tracks.some((t) => t.keyframes.length >= 2) || !!(
    clip.motion?.textAnimations?.length || clip.motion?.pathTrims?.length || clip.motion?.audio?.length)
}

function animationNodeIds(clip: AnimationClip) {
  return [...new Set([
    ...clip.tracks.map(track => track.nodeId),
    ...(clip.motion?.pathTrims ?? []).map(track => track.nodeId),
    ...(clip.motion?.textAnimations ?? []).map(track => track.nodeId),
  ])]
}

/**
 * The eligibility gate, rung by rung:
 * 1. action resolves a playable clip on this page —
 *    failure is `missing_source`;
 * 2. `disableJit` → `jit_disabled`;
 * 3. prototype-lib present (kernel bake source available) — otherwise
 *    `missing_prototype_lib`;
 * 4. changing keyframes or `transitionOverridesEnabled` — otherwise
 *    `legacy_required`;
 * 5. materialization (bake) — failure is `materialization_failed`.
 * A fallback still plays: the legacy track drives the same state machine,
 * only the per-frame advance source differs.
 */
export function resolvePlaybackTrack(
  doc: DesignDocument,
  input: PlaybackGateInput,
  deps: PlaybackGateDeps = {},
): PlaybackGateResult {
  const clip = doc.animations?.find((c) => c.id === input.clipId && c.pageId === input.pageId)
  if (!clip || (clip.tracks.length === 0 && !clipHasMotion(clip)))
    return { implementation: 'legacy', outcome: 'fallback', fallbackReason: 'missing_source' }
  if (input.disableJit)
    return { implementation: 'legacy', outcome: 'fallback', fallbackReason: 'jit_disabled' }
  const bakeSource = deps.bakeSource ?? createKernelClipBakeSource(deps.isKernelReady ?? (() => false))
  if (!bakeSource.available())
    return { implementation: 'legacy', outcome: 'fallback', fallbackReason: 'missing_prototype_lib' }
  const jitEligible = clipHasMotion(clip) || !!input.transitionOverridesEnabled
  if (!jitEligible)
    return { implementation: 'legacy', outcome: 'fallback', fallbackReason: 'legacy_required' }
  const handle = bakeSource.bake(doc, input.clipId, input.pageId)
  if (!handle)
    return { implementation: 'legacy', outcome: 'fallback', fallbackReason: 'materialization_failed' }
  return { implementation: 'jit', outcome: 'activated' }
}

// ---------------------------------------------------------------------------
// 2. Kernel bake contract (one bake, many samples)
// ---------------------------------------------------------------------------

/**
 * Activation handle, shaped after the wasm entry's return value in
 * `materializeJitNavigateAnimationNode`: `{timelineDefId,
 * durationUs}` plus the orchestration data the JS side derives from it.
 */
export type KernelBakeHandle = {
  timelineDefId: string
  durationUs: number
  /** Nodes the animation touches every frame — the dirty-invalidation set. */
  nodeIds: string[]
  /** Track snapshot with keyframe times sorted once per bake. */
  tracks: ReadonlyArray<{ nodeId: string; keyframeTimesMs: readonly number[] }>
  /**
   * `clone_free | clone_backed`. Ours is always `clone_free`: the
   * render path samples the live document through the kernel render contract
   * and never materializes clone carriers. `clone_backed` is the placeholder
   * for the kernel-level track-group follow-up.
   */
  jitSourceCloneMode: 'clone_free' | 'clone_backed'
}

export type AnimationBakeSource = {
  available(): boolean
  bake(doc: DesignDocument, clipId: string, pageId: string): KernelBakeHandle | null
}

/**
 * The default bake source for clip playback. Baking runs once per playback:
 * it validates the clip against the same rules the kernel renderer's
 * `prepare_frame` enforces (design-kernel/src/renderer.rs: clip exists, page
 * matches) so a bad clip fails at activation with a fallback reason instead
 * of an error per frame, snapshots the sorted keyframe times, and hands the
 * per-frame math a precomputed structure — the orchestration-layer analogue
 * of `PlanTree::sample_document_with_plan` (animation_plan.rs: "one bake per
 * transition, many samples").
 *
 * The kernel's bake track is now wasm-bound as `AnimationBakeSession` (the
 * stateful revision-bearing bake + plan cache + in-flight mutex; prototype
 * frame pairs are consumed by PrototypePlayer through it). This pure-TS
 * source is the fallback half of the seam; `createKernelClipBakeSource`
 * below layers kernel materialization on top of it whenever the session
 * binding is live. Per-frame kernel resampling is additionally skipped
 * upstream by the renderer's `prepare_animation` equality check whenever the
 * emitted sample is coalesced (see AnimationPlayback emission rule).
 */
function resolveClipBakeRoots(doc: DesignDocument, pageId: string, nodeIds: readonly string[]): string[] {
  const page = doc.pages.find((p) => p.id === pageId)
  if (!page) return []
  const rootOf = new Map<string, string>()
  for (const topId of page.children) {
    if (!Object.hasOwn(doc.nodes, topId)) continue
    const stack = [topId]
    while (stack.length) {
      const cur = stack.pop()
      if (cur === undefined || rootOf.has(cur)) continue
      rootOf.set(cur, topId)
      const children = doc.nodes[cur]?.children
      if (children?.length) {
        for (const childId of children) {
          if (Object.hasOwn(doc.nodes, childId) && !rootOf.has(childId)) stack.push(childId)
        }
      }
    }
  }
  const roots: string[] = []
  const seen = new Set<string>()
  for (const nodeId of nodeIds) {
    const candidate = rootOf.get(nodeId) ?? (Object.hasOwn(doc.nodes, nodeId) ? nodeId : undefined)
    if (candidate && !seen.has(candidate)) {
      seen.add(candidate)
      roots.push(candidate)
    }
  }
  if (roots.length) return roots
  for (const topId of page.children) {
    if (Object.hasOwn(doc.nodes, topId)) return [topId]
  }
  return []
}

export function createClipBakeSource(isKernelReady: () => boolean): AnimationBakeSource {
  return {
    available: () => isKernelReady(),
    bake(doc, clipId, pageId) {
      const clip = doc.animations?.find((c) => c.id === clipId && c.pageId === pageId)
      if (!clip || (clip.tracks.length === 0 && !clipHasMotion(clip))) return null
      if (!Number.isFinite(clip.durationMs) || clip.durationMs < 0) return null
      if (clip.delayMs !== undefined && (!Number.isFinite(clip.delayMs) || clip.delayMs < 0)) return null
      const tracks: { nodeId: string; keyframeTimesMs: number[] }[] = []
      for (const track of clip.tracks) {
        const node = Object.hasOwn(doc.nodes, track.nodeId) ? doc.nodes[track.nodeId] : undefined
        // The kernel sampler indexes keyframes[0]; an empty or dangling track
        // would fail inside the render worker, so bake rejects it up front.
        if (!node || track.keyframes.length === 0) return null
        if (track.keyframes.some((k) => !Number.isFinite(k.timeMs) || k.timeMs < 0)) return null
        tracks.push({
          nodeId: track.nodeId,
          keyframeTimesMs: track.keyframes.map((k) => k.timeMs).sort((a, b) => a - b),
        })
      }
      for (const trim of clip.motion?.pathTrims ?? []) {
        if (!Object.hasOwn(doc.nodes, trim.nodeId)) return null
      }
      for (const textAnim of clip.motion?.textAnimations ?? []) {
        if (!Object.hasOwn(doc.nodes, textAnim.nodeId)) return null
      }
      const audioAssets = clip.motion?.audioAssets
      for (const audio of clip.motion?.audio ?? []) {
        if (!audio || typeof audio !== 'object') return null
        if (typeof audio.startMs !== 'number' || !Number.isFinite(audio.startMs) || audio.startMs < 0) return null
        if (typeof audio.durationMs !== 'number' || !Number.isFinite(audio.durationMs) || audio.durationMs <= 0) return null
        if (audio.offsetMs !== undefined && (typeof audio.offsetMs !== 'number' || !Number.isFinite(audio.offsetMs) || audio.offsetMs < 0)) return null
        if (audio.volume !== undefined && (typeof audio.volume !== 'number' || !Number.isFinite(audio.volume) || audio.volume < 0 || audio.volume > 1)) return null
        const rawAudio = audio as Record<string, unknown>
        const hasSrc = Object.hasOwn(rawAudio, 'src')
        const hasAssetId = typeof audio.assetId === 'string' && audio.assetId.trim().length > 0
        if (hasSrc) {
          if (typeof rawAudio.src !== 'string' || !rawAudio.src.trim()) return null
        } else if (!hasAssetId) {
          return null
        }
        if (hasAssetId && audioAssets !== undefined) {
          const asset = Object.hasOwn(audioAssets, audio.assetId) ? audioAssets[audio.assetId] : undefined
          if (!asset || typeof asset.data !== 'string' || !asset.data.trim() || !Number.isFinite(asset.durationMs) || asset.durationMs <= 0) {
            return null
          }
        }
      }
      return {
        timelineDefId: clip.id,
        durationUs: Math.max(0, Math.round(clip.durationMs * 1000)),
        nodeIds: animationNodeIds(clip),
        tracks,
        jitSourceCloneMode: 'clone_free',
      }
    },
  }
}

/**
 * Kernel-backed bake source: the reserved seam of `createClipBakeSource`'s
 * contract, slotted into the wasm `AnimationBakeSession`. Same contract
 * shape, same validation (delegated to the pure-TS source); when the kernel
 * session binding is live, the bake additionally materializes through the
 * kernel — one `bake` per top-level clip root node on the page at the
 * document's revision, the `materializeJitNavigateAnimationNode` analogue —
 * which registers each root pair in the kernel's in-flight mutex and warms
 * the plan cache (the cache entry outlives the immediately released guard). A
 * kernel-side failure (e.g. a `BakeConflict` against another live playback)
 * fails the bake so the gate ladder reports `materialization_failed`; when
 * the binding is unavailable the pure-TS handle stands as the fallback.
 */
export function createKernelClipBakeSource(isKernelReady: () => boolean): AnimationBakeSource {
  const fallback = createClipBakeSource(isKernelReady)
  return {
    available: fallback.available,
    bake(doc, clipId, pageId) {
      const handle = fallback.bake(doc, clipId, pageId)
      if (!handle) return null
      const roots = resolveClipBakeRoots(doc, pageId, handle.nodeIds)
      if (!roots.length) return handle
      const session = createAnimationBakeSession()
      if (!session) return handle
      try {
        const json = serializeDocumentJson(doc)
        const revision = kernelBakeRevision(doc)
        for (const rootId of roots) {
          session.bake(json, json, rootId, rootId, revision)
        }
      } catch {
        return null
      } finally {
        session.free()
      }
      return handle
    },
  }
}

// ---------------------------------------------------------------------------
// 3. Per-frame dirty invalidation
// ---------------------------------------------------------------------------

/**
 * Accumulator for the per-frame `dirtyNode` contract (object
 * animations call `dirtinessTracker.dirtyNode(target)` every frame while in
 * progress). The playback marks its baked node set on every emitted frame;
 * damage consumers (tile/damage scheduling) drain the set when they repaint.
 */
export class AnimationDirtyTracker {
  private pending = new Set<string>()
  private markedTotal = 0
  markFrame(nodeIds: Iterable<string>): void {
    for (const id of nodeIds) this.pending.add(id)
    this.markedTotal += 1
  }
  /** Drains: returns the accumulated ids and clears the pending set. */
  drain(): string[] {
    const out = [...this.pending]
    this.pending.clear()
    return out
  }
  get pendingCount(): number {
    return this.pending.size
  }
  get framesMarked(): number {
    return this.markedTotal
  }
  clear(): void {
    this.pending.clear()
    this.markedTotal = 0
  }
}

// ---------------------------------------------------------------------------
// 4. Playback state machine
// ---------------------------------------------------------------------------

export type PlaybackState = 'IDLE' | 'PLAYING' | 'SCRUB' | 'SETTLING' | 'COMMITTED' | 'ABORTED'
export type PlaybackEndOutcome = 'COMMIT' | 'ABORT'

export type PlaybackSampleEvent = {
  /** Raw (un-eased) display time for the kernel render sample. */
  timeMs: number
  /** Raw transition-window ratio in [0,1]. */
  progress: number
  dirtyNodeIds: string[]
}

export type PlaybackEndEvent = {
  outcome: PlaybackEndOutcome
  state: 'COMMITTED' | 'ABORTED'
  timeMs: number
}

export type PlaybackTick = {
  state: PlaybackState
  progress: number
  timeMs: number
  /** Set on exactly the frame that finalized COMMIT or ABORT. */
  ended: PlaybackEndOutcome | null
  /** Whether this frame emitted a fresh sample (false = coalesced duplicate). */
  emitted: boolean
}

export const LEGACY_DT_CLAMP_SECONDS = 1 / 30

export type AnimationPlaybackOptions = {
  durationMs: number
  delayMs?: number
  repeat?: AnimationClip['repeat']
  /** Dirty targets, normally the bake handle's `nodeIds`. */
  dirtyNodeIds?: readonly string[]
  /**
   * `easingFunction.get(rawProgress)` equivalent. Null by
   * default: clip easing is applied inside the kernel sampler
   * (`sample_validated` runs `a.easing.sample(...)`), and the orchestrator
   * deliberately does not double-apply it. Injected only by consumers that
   * consume eased progress outside the render sample.
   */
  easingGet?: (rawProgress: number) => number
  /** Wall-clock source for SETTLING interpolation (injectable for tests). */
  now?: () => number
  onSample?: (event: PlaybackSampleEvent) => void
  onDirtyNodes?: (nodeIds: string[]) => void
  onEnd?: (event: PlaybackEndEvent) => void
  stats?: PlaybackOrchestrationStats
  debug?: boolean
}

const defaultNow = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()

const isActiveState = (s: PlaybackState) => s === 'PLAYING' || s === 'SCRUB' || s === 'SETTLING'

export class AnimationPlayback {
  private stateValue: PlaybackState = 'IDLE'
  private elapsedMs = 0
  private lastEmittedTimeMs: number | null = null
  private lastProgress = 0
  private externalControl = false
  private scrubProgress = 0
  private settle: {
    startProgress: number
    targetProgress: number
    startTimeMs: number
    durationUs: number
    commitOnFinish: boolean
  } | null = null
  private lastSettleDurationUs: number | null = null
  private readonly options: AnimationPlaybackOptions &
    Required<Pick<AnimationPlaybackOptions, 'delayMs' | 'repeat' | 'now'>>
  readonly dirtyTracker = new AnimationDirtyTracker()

  constructor(options: AnimationPlaybackOptions) {
    const durationMs = Number.isFinite(options.durationMs) ? Math.max(0, options.durationMs) : 0
    const delayMs = options.delayMs !== undefined && Number.isFinite(options.delayMs) ? Math.max(0, options.delayMs) : 0
    this.options = {
      ...options,
      durationMs,
      delayMs,
      repeat: options.repeat ?? 'once',
      now: options.now ?? defaultNow,
    }
  }

  get state(): PlaybackState {
    return this.stateValue
  }
  get progress(): number {
    return this.lastProgress
  }
  get timeMs(): number {
    return this.lastEmittedTimeMs ?? this.computeTimeMs()
  }
  get settleDurationUs(): number | null {
    return this.lastSettleDurationUs
  }
  isExternallyControlled(): boolean {
    return this.stateValue === 'SCRUB' || this.stateValue === 'SETTLING' || this.externalControl
  }

  /** IDLE/terminal → PLAYING; re-arms the whole lifecycle. */
  start(initialElapsedMs = 0): boolean {
    if (isActiveState(this.stateValue)) return false
    if (!Number.isFinite(initialElapsedMs)) return false
    this.dirtyTracker.clear()
    this.elapsedMs = Math.max(0, initialElapsedMs)
    this.lastEmittedTimeMs = null
    this.lastProgress = this.computeProgress(this.computeTimeMs())
    this.externalControl = false
    this.settle = null
    this.lastSettleDurationUs = null
    this.stateValue = 'PLAYING'
    return true
  }

  tick(elapsedMs: number): PlaybackTick {
    if (this.stateValue === 'SETTLING') return this.advanceSettling()
    if (this.stateValue !== 'PLAYING') return this.terminalTick()
    if (!Number.isFinite(elapsedMs)) return this.terminalTick()
    this.externalControl = false
    this.elapsedMs = Math.max(0, elapsedMs)
    return this.frameFromElapsed()
  }

  /** Legacy-track advance: accumulates dt, clamped to 1/30s per frame. */
  advance(dtSeconds: number): PlaybackTick {
    if (this.stateValue === 'SETTLING') return this.advanceSettling()
    if (this.stateValue !== 'PLAYING') return this.terminalTick()
    if (!Number.isFinite(dtSeconds)) return this.terminalTick()
    this.externalControl = false
    const dt = Math.min(Math.max(dtSeconds, 0), LEGACY_DT_CLAMP_SECONDS)
    this.elapsedMs += dt * 1000
    return this.frameFromElapsed()
  }

  seek(timeMs: number): PlaybackTick {
    if (this.stateValue === 'SETTLING') return this.advanceSettling()
    if (this.stateValue !== 'PLAYING') return this.terminalTick()
    if (!Number.isFinite(timeMs)) return this.terminalTick()
    this.externalControl = true
    this.elapsedMs = Math.max(0, timeMs)
    const clampedTime = this.computeTimeMs()
    return this.emit('PLAYING', this.computeProgress(clampedTime), clampedTime, null)
  }

  /** PLAYING → SCRUB (external drag takes over the time source). */
  beginScrub(): boolean {
    if (this.stateValue !== 'PLAYING') return false
    this.scrubProgress = clamp01(this.lastProgress)
    this.externalControl = true
    this.stateValue = 'SCRUB'
    return true
  }

  setScrubProgress(ratio: number): PlaybackTick {
    if (this.stateValue !== 'SCRUB') return this.terminalTick()
    if (!Number.isFinite(ratio)) return this.terminalTick()
    this.scrubProgress = clamp01(ratio)
    const timeMs = this.options.delayMs + this.scrubProgress * this.options.durationMs
    return this.emit('SCRUB', this.scrubProgress, timeMs, null)
  }

  releaseScrub(commitOnFinish: boolean): boolean {
    if (this.stateValue !== 'SCRUB') return false
    const current = clamp01(this.scrubProgress)
    const target = commitOnFinish ? 1 : 0
    const durationUs = Math.max(1, Math.round(Math.abs(target - current) * this.options.durationMs * 1000))
    const startTimeMs = this.options.now()
    if (!Number.isFinite(startTimeMs)) {
      this.lastSettleDurationUs = durationUs
      this.settle = null
      const outcome: PlaybackEndOutcome = commitOnFinish ? 'COMMIT' : 'ABORT'
      this.stateValue = outcome === 'COMMIT' ? 'COMMITTED' : 'ABORTED'
      const timeMs = this.options.delayMs + target * this.options.durationMs
      this.emit(this.stateValue, target, timeMs, outcome)
      return true
    }
    this.settle = {
      startProgress: current,
      targetProgress: target,
      startTimeMs,
      durationUs,
      commitOnFinish,
    }
    this.lastSettleDurationUs = durationUs
    this.stateValue = 'SETTLING'
    return true
  }

  /** SCRUB → PLAYING at the scrubbed timestamp without snapping to 0% or 100%
   * and without terminating loop/alternate playback. */
  endScrub(timeMs?: number, resume = true): boolean {
    if (this.stateValue !== 'SCRUB') return false
    const rawTime =
      timeMs !== undefined && Number.isFinite(timeMs)
        ? Math.max(0, timeMs)
        : this.options.delayMs + clamp01(this.scrubProgress) * this.options.durationMs
    this.settle = null
    this.lastSettleDurationUs = null
    this.elapsedMs = rawTime
    const clampedTime = this.computeTimeMs()
    this.elapsedMs = clampedTime
    this.externalControl = !resume
    this.stateValue = 'PLAYING'
    this.emit('PLAYING', this.computeProgress(clampedTime), clampedTime, null)
    return true
  }

  commit(): boolean {
    if (!isActiveState(this.stateValue)) return false
    this.settle = null
    this.stateValue = 'COMMITTED'
    const timeMs = this.options.delayMs + this.options.durationMs
    this.emit('COMMITTED', 1, timeMs, 'COMMIT')
    return true
  }

  abort(): boolean {
    if (!isActiveState(this.stateValue)) return false
    this.settle = null
    const timeMs = this.timeMs
    this.stateValue = 'ABORTED'
    if (this.options.stats) this.options.stats.abortEnds += 1
    this.options.onEnd?.({ outcome: 'ABORT', state: 'ABORTED', timeMs })
    this.debugLog('abort at', Math.round(timeMs), 'ms')
    return true
  }

  easedTransitionProgress(): number {
    const raw = this.progress
    if (!this.options.easingGet || this.isExternallyControlled()) return raw
    return this.options.easingGet(raw)
  }

  // -- internals ----------------------------------------------------------

  private computeTimeMs(): number {
    const { delayMs, durationMs, repeat } = this.options
    const total = delayMs + durationMs
    const elapsed = Number.isFinite(this.elapsedMs) ? Math.max(0, this.elapsedMs) : 0
    if (repeat === 'once') return clamp(elapsed, 0, total)
    return elapsed
  }
  private computeProgress(timeMs: number): number {
    if (!Number.isFinite(timeMs)) return 0
    const { delayMs, durationMs, repeat } = this.options
    if (durationMs <= 0) return timeMs >= delayMs ? 1 : 0
    const active = timeMs - delayMs
    if (active <= 0) return 0
    if (repeat === 'once') return clamp01(active / durationMs)
    const cycleIndex = Math.floor(active / durationMs)
    const frac = clamp01((active - cycleIndex * durationMs) / durationMs)
    if (repeat === 'loop') return frac
    return cycleIndex % 2 === 1 ? clamp01(1 - frac) : frac
  }

  private frameFromElapsed(): PlaybackTick {
    const { delayMs, durationMs, repeat } = this.options
    const total = delayMs + durationMs
    if (repeat === 'once' && this.elapsedMs >= total) {
      this.stateValue = 'COMMITTED'
      return this.emit('COMMITTED', 1, total, 'COMMIT')
    }
    const timeMs = this.computeTimeMs()
    return this.emit('PLAYING', this.computeProgress(timeMs), timeMs, null)
  }

  private advanceSettling(): PlaybackTick {
    const settle = this.settle
    if (!settle) return this.terminalTick()
    const nowMs = this.options.now()
    if (!Number.isFinite(nowMs) || !Number.isFinite(settle.startTimeMs)) {
      const outcome: PlaybackEndOutcome = settle.commitOnFinish ? 'COMMIT' : 'ABORT'
      this.stateValue = outcome === 'COMMIT' ? 'COMMITTED' : 'ABORTED'
      this.settle = null
      const timeMs = this.options.delayMs + settle.targetProgress * this.options.durationMs
      return this.emit(this.stateValue, settle.targetProgress, timeMs, outcome)
    }
    const elapsedUs = (nowMs - settle.startTimeMs) * 1000
    const ratio = clamp01(elapsedUs / Math.max(1, settle.durationUs))
    const progress = clamp01(
      settle.startProgress + (settle.targetProgress - settle.startProgress) * ratio,
    )
    const timeMs = this.options.delayMs + progress * this.options.durationMs
    if (elapsedUs >= settle.durationUs) {
      const outcome: PlaybackEndOutcome = settle.commitOnFinish ? 'COMMIT' : 'ABORT'
      this.stateValue = outcome === 'COMMIT' ? 'COMMITTED' : 'ABORTED'
      this.settle = null
      return this.emit(
        outcome === 'COMMIT' ? 'COMMITTED' : 'ABORTED',
        settle.targetProgress,
        timeMs,
        outcome,
      )
    }
    return this.emit('SETTLING', progress, timeMs, null)
  }

  private terminalTick(): PlaybackTick {
    const timeMs = this.lastEmittedTimeMs ?? this.computeTimeMs()
    return {
      state: this.stateValue,
      progress: this.stateValue === 'COMMITTED' ? 1 : this.lastProgress,
      timeMs,
      ended: null,
      emitted: false,
    }
  }

  /**
   * Emission rule: a sample fires only when the display time actually
   * changed. Unchanged samples coalesce, which keeps the kernel renderer's
   * `prepare_animation` equality skip path (renderer.rs: identical
   * `{clipId, timeMs}` requests do no resampling) and avoids React churn
   * while paused or scrubbing onto the same slot.
   */
  private emit(
    state: PlaybackState,
    progress: number,
    timeMs: number,
    ended: PlaybackEndOutcome | null,
  ): PlaybackTick {
    if (!Number.isFinite(timeMs) || !Number.isFinite(progress)) {
      return this.terminalTick()
    }
    const stats = this.options.stats
    this.lastProgress = progress
    const emitted = this.lastEmittedTimeMs === null || !Object.is(this.lastEmittedTimeMs, timeMs)
    if (emitted) {
      this.lastEmittedTimeMs = timeMs
      const dirty = this.options.dirtyNodeIds ?? []
      if (dirty.length) this.dirtyTracker.markFrame(dirty)
      if (stats) {
        stats.framesEmitted += 1
        stats.dirtyNodesMarked += dirty.length
      }
      this.options.onSample?.({ timeMs, progress, dirtyNodeIds: [...dirty] })
      if (dirty.length) this.options.onDirtyNodes?.([...dirty])
    } else if (stats) {
      stats.framesCoalesced += 1
    }
    if (ended) {
      if (stats) {
        if (ended === 'COMMIT') stats.commitEnds += 1
        else stats.abortEnds += 1
      }
      this.options.onEnd?.({
        outcome: ended,
        state: ended === 'COMMIT' ? 'COMMITTED' : 'ABORTED',
        timeMs,
      })
      this.debugLog('ended', ended, 'at', Math.round(timeMs), 'ms')
    }
    return { state, progress, timeMs, ended, emitted }
  }

  private debugLog(...parts: unknown[]) {
    if (this.options.debug) console.debug('[animation-orchestrator]', ...parts)
  }
}

// ---------------------------------------------------------------------------
// 5. Session façade + stats
// ---------------------------------------------------------------------------

export type PlaybackOrchestrationStats = {
  gateAttempts: number
  jitActivations: number
  legacyFallbacks: number
  fallbacks: Record<PlaybackFallbackReason, number>
  framesEmitted: number
  framesCoalesced: number
  dirtyNodesMarked: number
  commitEnds: number
  abortEnds: number
}

export function createPlaybackOrchestrationStats(): PlaybackOrchestrationStats {
  return {
    gateAttempts: 0,
    jitActivations: 0,
    legacyFallbacks: 0,
    fallbacks: {
      jit_disabled: 0,
      legacy_required: 0,
      missing_source: 0,
      missing_prototype_lib: 0,
      materialization_failed: 0,
    },
    framesEmitted: 0,
    framesCoalesced: 0,
    dirtyNodesMarked: 0,
    commitEnds: 0,
    abortEnds: 0,
  }
}

export type OrchestratedPlaybackStart = {
  gate: PlaybackGateResult
  /** Present when the JIT track activated (the `{timelineDefId, durationUs}` analogue). */
  bake: KernelBakeHandle | null
  /** Always created when the clip resolves — the legacy track plays the same machine. */
  playback: AnimationPlayback | null
  stats: PlaybackOrchestrationStats
}

export type OrchestratedPlaybackDeps = PlaybackGateDeps & {
  now?: () => number
  easingGet?: (rawProgress: number) => number
  debug?: boolean
  onSample?: (event: PlaybackSampleEvent) => void
  onDirtyNodes?: (nodeIds: string[]) => void
  onEnd?: (event: PlaybackEndEvent) => void
  stats?: PlaybackOrchestrationStats
}

/**
 * Activation entry: runs the gate ladder once per playback (never per
 * frame), bakes when the JIT track activates, and assembles the state
 * machine. Fallback telemetry lands in `stats` and, with `debug`, in
 * `console.debug` — the `ur`/`ui` fields (`implementation`, `outcome`,
 * `fallbackReason`) map one to one.
 */
export function startOrchestratedPlayback(
  doc: DesignDocument,
  input: PlaybackGateInput,
  deps: OrchestratedPlaybackDeps = {},
): OrchestratedPlaybackStart {
  const stats = deps.stats ?? createPlaybackOrchestrationStats()
  stats.gateAttempts += 1
  const bakeSource = deps.bakeSource ?? createKernelClipBakeSource(deps.isKernelReady ?? (() => false))
  let cachedBake: KernelBakeHandle | null | undefined
  let bakedOnce = false
  const gateSource: AnimationBakeSource = {
    available: () => bakeSource.available(),
    bake(sourceDoc, clipId, pageId) {
      if (!bakedOnce) {
        bakedOnce = true
        cachedBake = bakeSource.bake(sourceDoc, clipId, pageId)
      }
      return cachedBake ?? null
    },
  }
  const gate = resolvePlaybackTrack(doc, input, { ...deps, bakeSource: gateSource })
  const matchedClip = doc.animations?.find((c) => c.id === input.clipId && c.pageId === input.pageId)
  const buildPlayback = (dirtyNodeIds: readonly string[]) =>
    matchedClip && !(typeof matchedClip.durationMs === 'number' && matchedClip.durationMs < 0)
      ? new AnimationPlayback({
          durationMs: Number.isFinite(matchedClip.durationMs) ? Math.max(0, matchedClip.durationMs) : 0,
          delayMs: Number.isFinite(matchedClip.delayMs) ? Math.max(0, matchedClip.delayMs) : 0,
          repeat: matchedClip.repeat,
          dirtyNodeIds,
          easingGet: deps.easingGet,
          now: deps.now,
          onSample: deps.onSample,
          onDirtyNodes: deps.onDirtyNodes,
          onEnd: deps.onEnd,
          stats,
          debug: deps.debug,
        })
      : null
  let bake: KernelBakeHandle | null = null
  if (gate.outcome === 'activated') {
    bake = cachedBake ?? null
    if (!bake) {
      // The source went unavailable between the availability check and the
      // bake; degrade to legacy rather than play without a handle.
      stats.fallbacks.materialization_failed += 1
      stats.legacyFallbacks += 1
      if (deps.debug)
        console.debug('[animation-orchestrator] jit fallback:', 'materialization_failed')
      const fallbackGate: PlaybackGateResult = {
        implementation: 'legacy',
        outcome: 'fallback',
        fallbackReason: 'materialization_failed',
      }
      return {
        gate: fallbackGate,
        bake: null,
        playback: buildPlayback(matchedClip ? animationNodeIds(matchedClip) : []),
        stats,
      }
    }
    stats.jitActivations += 1
  } else {
    stats.legacyFallbacks += 1
    stats.fallbacks[gate.fallbackReason ?? 'legacy_required'] += 1
    if (deps.debug)
      console.debug(
        '[animation-orchestrator] jit fallback:',
        gate.fallbackReason ?? 'legacy_required',
      )
    if (gate.fallbackReason === 'missing_source') {
      return { gate, bake: null, playback: null, stats }
    }
  }
  return {
    gate,
    bake,
    playback: buildPlayback(bake ? bake.nodeIds : matchedClip ? animationNodeIds(matchedClip) : []),
    stats,
  }
}
