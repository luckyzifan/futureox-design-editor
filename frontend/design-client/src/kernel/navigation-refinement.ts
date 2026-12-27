import { KERNEL_ERROR_CODES } from './error-codes'
import type { RenderMailbox } from './render-mailbox'

/** Product-default budget for one refinement burst: a 60 Hz display frame. */
export const NAVIGATION_REFINEMENT_BUDGET_MS = 16
/** Lower clamp for a derived burst budget (>= a 240 Hz display frame stays
 * above it; faster panels keep a minimum useful turn instead of 1 ms). */
export const MIN_NAVIGATION_REFINEMENT_BUDGET_MS = 4
const MIN_DISPLAY_FREQUENCY_HZ = 1
const MAX_DISPLAY_FREQUENCY_HZ = 1000
const validDisplayFrequencyHz = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) &&
  value >= MIN_DISPLAY_FREQUENCY_HZ && value <= MAX_DISPLAY_FREQUENCY_HZ &&
  Number(value.toFixed(3)) === value

/** Derive the refinement burst budget from the host-reported display refresh
 * rate (including bounded decimals such as 59.94 or 119.88 Hz): one display
 * frame (k = 1), clamped to [4, 16] ms. Hosts that did not report a frequency
 * (web, older bridges, Electron's 0 "unknown") keep the exact 16 ms product
 * default, so 60 Hz panels do not regress. The value is trusted host
 * configuration only; it is never read from the document, storage or a render
 * request. */
export function navigationRefinementBudgetMs(displayFrequencyHz?: number): number {
  if (!validDisplayFrequencyHz(displayFrequencyHz)) return NAVIGATION_REFINEMENT_BUDGET_MS
  return Math.min(NAVIGATION_REFINEMENT_BUDGET_MS,
    Math.max(MIN_NAVIGATION_REFINEMENT_BUDGET_MS, 1000 / displayFrequencyHz))
}

export type NavigationRefinementGoal = {
  /** Includes content/session, viewport, DPR and presenter-device ownership. */
  scope: string
  /** Identifies a useful demand for this single raster turn. */
  sequence: number | string
  continuous?: boolean
  coveredOverviewZoom?: number
  budgetMs?: number
  current(): boolean
  /** Resolve one current visible native miss at execution time, then await it. */
  run(): Promise<void | boolean>
  failed(error: unknown): void
}

/** Bounded fairness between continuity previews and actual screen-density
 * tiles. At most one queued/running turn, no private render queue and no
 * unbounded on-screen exemption. Camera updates replace the goal, not useful
 * already-started world pixels. A scope change revokes queued work. */
export class NavigationRefinementScheduler {
  private goal?: NavigationRefinementGoal
  private busy = false
  private overview?: { scope: string; zoom: number; start: number }
  private credit?: { scope: string; sequence: NavigationRefinementGoal['sequence'] }

  constructor(private readonly mailbox: Pick<RenderMailbox, 'run'>) {}

  update(goal?: NavigationRefinementGoal) {
    this.goal = goal
    if (goal && (goal.scope !== this.overview?.scope || !goal.coveredOverviewZoom)) this.overview = undefined
  }

  /** Coalesce the first burst of sub-unit inward focus requests. The exact
   * settled viewport is independent and never waits for this speculative
   * work. Only a new camera can start it, never a timer firing after input. */
  private waitForOverview(scope: string, zoom: number) {
    const now = performance.now(), pending = this.overview
    if (!pending || pending.scope !== scope || zoom < pending.zoom) {
      this.overview = { scope, zoom, start: now }
      return true
    }
    // Promote sustained motion once it crosses a half octave, or on the
    // next camera after a sample period. Repeated stationary callbacks do
    // not compete with the exact full camera.
    return zoom === pending.zoom || zoom < pending.zoom * Math.SQRT2 && now - pending.start < 160
  }

  async request(): Promise<boolean> {
    const requested = this.goal
    if (!requested || this.busy || !requested.current() ||
        this.credit?.scope === requested.scope && this.credit.sequence === requested.sequence) return false
    if (requested.coveredOverviewZoom && this.waitForOverview(requested.scope, requested.coveredOverviewZoom)) return false
    this.busy = true
    const owns = () => this.goal?.scope === requested.scope && this.goal.current()
    const previousCredit = this.credit
    let activeCredit: { scope: string; sequence: NavigationRefinementGoal['sequence'] } | undefined
    try {
      let more = false, spent = 0, reserve = 0, turns = 0
      do {
      more = false
      await this.mailbox.run(owns, async () => {
        // Read the latest goal only after older preview work releases the
        // mailbox. Never refine the obsolete camera which earned the turn.
        const goal = this.goal
        if (goal && owns()) {
          // A queued turn may retarget to a newer sample. Spend that actual
          // sample's credit as well, so it cannot earn a second identical turn.
          activeCredit = { scope: goal.scope, sequence: goal.sequence }
          this.credit = activeCredit
          const started = performance.now()
          more = await goal.run() === true && goal.continuous === true
          const cost = Math.max(0, performance.now() - started)
          spent += cost
          // A burst cannot interrupt a tile in progress. Only
          // admit another optional repair if the last one would fit again.
          // Do not borrow the next input's credit or queue a private retry.
          reserve = goal.budgetMs === undefined ? 0 : cost
        }
      })
      turns++
      // Release queue ownership after every tile. Actual measured work bounds
      // a burst; a slow tile cannot imply a millisecond preemption guarantee.
      } while (more && owns() && turns < 4 && spent + reserve < (this.goal?.budgetMs ?? Infinity))
      return true
    } catch (error) {
      if (String(error).includes(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)) {
        if (activeCredit && this.credit === activeCredit) this.credit = previousCredit
      } else {
        const current = this.goal
        if (current && owns()) current.failed(error)
      }
      return false
    } finally { this.busy = false }
  }
}
