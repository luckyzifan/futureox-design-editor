/** Scheduling observations only. Completion here cannot free textures,
 * scratch, image tables, or advance a resource epoch. A resource owner
 * can join an observation only after proving its own covered submission. */
export class RasterQueuePacer {
  private observations: { sequence: number; done: Promise<void> }[] = []
  private failure?: { error: unknown }
  private check() { if (this.failure) throw this.failure.error }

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
      const oldest=this.observations[0]
      if(measureBlock && oldest) await measureBlock(async()=>{await oldest.done; this.check()})
      else {await oldest?.done; this.check()}
    }
  }
}

export const RASTER_SLICE_COMMANDS = 2048
// Even a small page overview can touch every layer. Bound the draw prefix
// ahead of a new camera frame without changing the uniform arena or epochs.
export const OVERVIEW_SLICE_DRAWS = 128

// A few large filtered draws can cover more pixels than thousands of
// small shapes. This is a submission checkpoint, never a render size cap.
export const BYTE_RASTER_SLICE_PIXELS = 8 * 1024 * 1024
