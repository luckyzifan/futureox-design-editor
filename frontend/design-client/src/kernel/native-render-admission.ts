/** Closed loop from a measured native raster cost to the interactive
 * admission size. The kernel still owns the gesture-semantic ceiling
 * ({1,2,8}); this module only paces below that ceiling while a measured
 * pressure signal holds. Zero load leaves the kernel batch untouched, so the
 * default path is the unchanged one. Export and exact final frames are never
 * admitted here: the bridge keeps their queue position (see
 * frontend/design-desktop/src/native-render.mjs) and this module only sizes
 * batches that the surface may re-plan, never drops them. */

export const NATIVE_ADMISSION_FRAME_BUDGET_MS = 32
export const MIN_NATIVE_ADMISSION_FRAME_BUDGET_MS = 8
export const MAX_NATIVE_ADMISSION_FRAME_BUDGET_MS = 64
export const NATIVE_ADMISSION_MAX_BATCH = 8
/** Engage at one full frame budget of measured per-tile cost; release below
 * half of it. The gap is the anti-oscillation band. */
export const NATIVE_ADMISSION_HIGH_MS = NATIVE_ADMISSION_FRAME_BUDGET_MS
export const NATIVE_ADMISSION_LOW_MS = NATIVE_ADMISSION_FRAME_BUDGET_MS / 2

const validDisplayFrequencyHz = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) &&
  value >= 1 && value <= 1000 && Number(value.toFixed(3)) === value

/** Derive a bounded two-frame interactive raster budget from host-owned display
 * refresh policy. 60 Hz and unknown hosts keep the 32 ms baseline; >60 Hz
 * displays (including fractional rates such as 119.88 Hz) and explicit host
 * `tileFrameBudgetMs` pins scale proportionally within [8, 64] ms without
 * trusting caller or document fields. */
export function selectNativeAdmissionFrameBudgetMs(
  displayFrequencyHz?: number,
  tileFrameBudgetMs?: number,
): number {
  const clamp = (value: number, max = MAX_NATIVE_ADMISSION_FRAME_BUDGET_MS) =>
    Math.min(max, Math.max(MIN_NATIVE_ADMISSION_FRAME_BUDGET_MS, value))
  if (typeof tileFrameBudgetMs === 'number' && Number.isFinite(tileFrameBudgetMs) && tileFrameBudgetMs > 0) {
    return clamp(Math.round(tileFrameBudgetMs * 2))
  }
  if (validDisplayFrequencyHz(displayFrequencyHz) && displayFrequencyHz > 60) {
    return clamp(Math.ceil(2000 / displayFrequencyHz), NATIVE_ADMISSION_FRAME_BUDGET_MS)
  }
  return NATIVE_ADMISSION_FRAME_BUDGET_MS
}

export type NativeAdmissionSample = {
  /** Exponentially smoothed per-tile native raster time; 0 when unmeasured. */
  tileMs: number
  /** Tiles still queued for this plan when the next batch is admitted. */
  queueDepth: number
  /** The previous batch was refused or superseded by a full render queue. */
  queueFull?: boolean
}

export type NativeAdmissionState = {
  engaged: boolean
  limit: number
}

export const NATIVE_ADMISSION_IDLE: NativeAdmissionState = Object.freeze({ engaged: false, limit: 0 })

export type NativeAdmission = {
  state: NativeAdmissionState
  limit: number
}

/** One bounded admission step. Slow tiles shrink the batch immediately; a
 * recovered measurement grows it by at most one doubling per observation, and
 * only inside the hysteresis band. A queued plan keeps a measured hold; an
 * empty queue releases the pacing in one step. */
export function nextNativeAdmission(
  state: NativeAdmissionState,
  kernelBatchLimit: number,
  sample: NativeAdmissionSample,
  frameBudgetMs = NATIVE_ADMISSION_FRAME_BUDGET_MS,
): NativeAdmission {
  if (
    !Number.isSafeInteger(kernelBatchLimit) ||
    kernelBatchLimit < 1 ||
    kernelBatchLimit > NATIVE_ADMISSION_MAX_BATCH
  )
    throw new Error('Invalid native admission batch limit')
  const budgetMs =
    typeof frameBudgetMs === 'number' && Number.isFinite(frameBudgetMs) && frameBudgetMs >= MIN_NATIVE_ADMISSION_FRAME_BUDGET_MS
      ? Math.min(MAX_NATIVE_ADMISSION_FRAME_BUDGET_MS, frameBudgetMs)
      : NATIVE_ADMISSION_FRAME_BUDGET_MS
  const highMs = budgetMs
  const lowMs = budgetMs / 2
  const tileMs = Number.isFinite(sample.tileMs) && sample.tileMs > 0 ? sample.tileMs : 0
  const queueDepth = Number.isSafeInteger(sample.queueDepth) && sample.queueDepth > 0 ? sample.queueDepth : 0
  const queueFull = sample.queueFull === true
  const pressured = queueFull || tileMs >= highMs
  const holding = state.engaged && tileMs >= lowMs && queueDepth > 0
  if (!pressured && !holding) {
    const released = { engaged: false, limit: kernelBatchLimit }
    return { state: released, limit: kernelBatchLimit }
  }
  // The issue's floor(fpsBudget/nativeTileMs) bound, capped by the kernel's
  // gesture ceiling. A full queue or a missing measurement admits one tile.
  const measured = queueFull || tileMs <= 0 ? 1 : Math.max(1, Math.floor(budgetMs / tileMs))
  const target = Math.min(kernelBatchLimit, measured)
  const previous = state.engaged ? state.limit : target
  const limit = Math.max(1, Math.min(target, previous * 2))
  const next = { engaged: true, limit }
  return { state: next, limit }
}

/** Per-surface admission owner. Holds only the hysteresis word; the caller
 * supplies the measured sample for every batch. */
export class NativeRenderAdmission {
  private state: NativeAdmissionState = NATIVE_ADMISSION_IDLE

  limit(
    kernelBatchLimit: number,
    sample: NativeAdmissionSample,
    frameBudgetMs = NATIVE_ADMISSION_FRAME_BUDGET_MS,
  ): number {
    const step = nextNativeAdmission(this.state, kernelBatchLimit, sample, frameBudgetMs)
    this.state = step.state
    return step.limit
  }

  reset() {
    this.state = NATIVE_ADMISSION_IDLE
  }
}

function errorText(error: unknown): string {
  if (typeof error === 'string') return error
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code
    const message = (error as { message?: unknown }).message
    return `${typeof code === 'string' ? `${code} ` : ''}${typeof message === 'string' ? message : ''}`
  }
  return String(error)
}

/** Structured queue-full classification: the desktop bridge tags its refusal
 * with code QUEUE_FULL, and older message-only surfaces keep matching. */
export function nativeRenderQueueFull(error: unknown): boolean {
  const text = errorText(error)
  return /(?:^|\s)QUEUE_FULL(?:\s|$)/.test(text) || /queue full/i.test(text)
}

/** A newer interactive preview replaced this queued request. The pixels are
 * stale by definition; the plan still owns every tile, so callers re-plan
 * instead of skipping them. Only the bridge's own phrase or code matches:
 * unrelated document-ownership "superseded" errors must stay failures. */
export function nativeRenderRequestSuperseded(error: unknown): boolean {
  const text = errorText(error)
  return /(?:^|\s)SUPERSEDED(?:\s|$)/.test(text) || /native render request superseded/i.test(text)
}