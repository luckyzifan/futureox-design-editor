/** One cancellable preparation job's shared-flag cancellation poll.
 *
 * The baseline 4 ms interval only exists when a SharedArrayBuffer cancel flag
 * is present. AC and unknown hosts keep it unchanged; a battery snapshot
 * re-arms the same job at 16 ms (still under one 60 Hz frame) instead of
 * hammering the Windows timer. Intervals are clamped, and a poll with no armed
 * job owns no timer. */
import { cancellationPollIntervalMs } from './power-policy'
import { currentPowerSnapshot } from './power-source'

export type CancellationTimer = {
  start: (run: () => void, intervalMs: number) => unknown
  stop: (handle: unknown) => void
}

const browserTimer: CancellationTimer = {
  start: (run, intervalMs) => setInterval(run, intervalMs),
  stop: handle => clearInterval(handle as ReturnType<typeof setInterval>),
}

export class CancellationPoll {
  private run?: () => void
  private handle?: unknown
  private readonly intervalMs: () => number
  private readonly timer: CancellationTimer

  constructor(intervalMs: () => number = () => cancellationPollIntervalMs(currentPowerSnapshot()),
    timer: CancellationTimer = browserTimer) {
    this.intervalMs = intervalMs
    this.timer = timer
  }

  arm(run: () => void): void {
    this.run = run
    this.restart()
  }

  /** Power transitions re-arm only while a job still waits for its reply. */
  rearm(): void {
    if (this.run) this.restart()
  }

  stop(): void {
    this.run = undefined
    this.clear()
  }

  private restart(): void {
    this.clear()
    if (this.run) this.handle = this.timer.start(this.run, this.intervalMs())
  }

  private clear(): void {
    if (this.handle === undefined) return
    this.timer.stop(this.handle)
    this.handle = undefined
  }
}