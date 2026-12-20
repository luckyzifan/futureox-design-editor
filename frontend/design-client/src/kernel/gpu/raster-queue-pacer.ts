const pacerWallClock =
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? () => performance.now()
    : () => Date.now()

export const RASTER_SLICE_COMMANDS = 2048
/** Lower clamp for adaptive GPU command slicing under queue saturation. */
export const MIN_ADAPTIVE_SLICE_COMMANDS = 256
// Even a small page overview can touch every layer. Bound the draw prefix
// ahead of a new camera frame without changing the uniform arena or epochs.
export const OVERVIEW_SLICE_DRAWS = 128

// A few large filtered draws can cover more pixels than thousands of
// small shapes. This is a submission checkpoint, never a render size cap.
export const BYTE_RASTER_SLICE_PIXELS = 8 * 1024 * 1024

/** Scheduling observations only. Completion here cannot free textures,
 * scratch, image tables, or advance a resource epoch. A resource owner
 * can join an observation only after proving its own covered submission. */
export class RasterQueuePacer {
  private observations: { sequence: number; done: Promise<void> }[] = []
  private failure?: { error: unknown }
  private readonly now: () => number
  private waitEwmaMs = 0
  private waitSamples = 0

  constructor(now: () => number = pacerWallClock) {
    this.now = now
  }

  private check() { if (this.failure) throw this.failure.error }

  /** Content-free bounded EWMA of observed high-water queue drain wait (ms). */
  observedWaitMs() { return this.waitEwmaMs }

  /** Recommend a host-bounded command slice limit based on observed GPU drain
   * pressure. Strictly narrows inside `[MIN_ADAPTIVE_SLICE_COMMANDS, baseLimit]`
   * and never widens past `baseLimit` or emits non-positive limits. */
  recommendedSliceCommands(frameBudgetMs: number, baseLimit = RASTER_SLICE_COMMANDS) {
    if (!Number.isSafeInteger(baseLimit) || baseLimit <= 0)
      throw new Error('Invalid raster slice command limit')
    if (!Number.isFinite(frameBudgetMs) || frameBudgetMs <= 0 || this.waitSamples === 0)
      return baseLimit
    const floor = Math.min(baseLimit, MIN_ADAPTIVE_SLICE_COMMANDS)
    if (this.waitEwmaMs <= frameBudgetMs * 0.5) return baseLimit
    let limit = baseLimit
    if (this.waitEwmaMs >= frameBudgetMs * 2) limit = Math.floor(baseLimit / 8)
    else if (this.waitEwmaMs >= frameBudgetMs) limit = Math.floor(baseLimit / 4)
    else limit = Math.floor(baseLimit / 2)
    return Math.max(floor, Math.min(baseLimit, limit))
  }

  private recordWait(elapsedMs: number) {
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return
    const clamped = Math.min(250, elapsedMs)
    this.waitEwmaMs = this.waitSamples === 0
      ? clamped
      : clamped > this.waitEwmaMs
        ? this.waitEwmaMs * 0.4 + clamped * 0.6
        : this.waitEwmaMs * 0.75 + clamped * 0.25
    this.waitSamples = Math.min(1024, this.waitSamples + 1)
  }

  /** Drop retired observations in place. The queue stays in submission order,
   * so the oldest recorded prefix is still observations[0]. */
  private retireThrough(completed: number) {
    let kept = 0
    for (let i = 0; i < this.observations.length; i++) {
      const item = this.observations[i]
      if (item.sequence > completed) this.observations[kept++] = item
    }
    this.observations.length = kept
  }

  private retireRecord(record: { sequence: number; done: Promise<void> }) {
    let kept = 0
    for (let i = 0; i < this.observations.length; i++) {
      const item = this.observations[i]
      if (item !== record) this.observations[kept++] = item
    }
    this.observations.length = kept
  }

  coveringCompletion(sequence: number): Promise<void> | undefined {
    this.check()
    return this.observations.find(item => item.sequence >= sequence)?.done.then(() => this.check())
  }

  async yield(sequence: number, completed: number, observe: () => Promise<void>,
    measureBlock?: (wait: () => Promise<void>) => Promise<void>) {
    this.check()
    this.retireThrough(completed)
    if (sequence <= completed) return
    if (this.observations.at(-1)?.sequence !== sequence) {
      const record = { sequence, done: Promise.resolve() }
      // Install both outcomes immediately, including synchronous queue errors.
      // An unattended low-water observation must never reject unhandled.
      let pending: Promise<void>
      try { pending = observe() } catch (error) { pending = Promise.reject(error) }
      record.done = pending.then(() => {
        this.retireRecord(record)
      }, error => { this.failure = { error } })
      this.observations.push(record)
    }
    if (sequence - completed >= 2) {
      // Wait only for the oldest recorded prefix, not for work/presentation
      // submitted after it. New camera composition can run during this await.
      const oldest = this.observations[0]
      const waitStarted = this.now()
      if (measureBlock && oldest) await measureBlock(async () => { await oldest.done; this.check() })
      else { await oldest?.done; this.check() }
      this.recordWait(this.now() - waitStarted)
    }
  }
}
