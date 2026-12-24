import { currentAutoSaveEnabled, currentAutosaveIdleMs } from './saving-preferences'

export const AUTOSAVE_IDLE_MS = 3000
export const AUTOSAVE_RETRY_BASE_MS = 500
export const AUTOSAVE_RETRY_MAX_MS = 8000
export const AUTOSAVE_MAX_RETRIES = 5

/** Keep one trailing save request while the current snapshot is being written. */
export class BufferedAutosave {
  private timer?: ReturnType<typeof setTimeout>
  private idleHandle?: number
  private retryTimer?: ReturnType<typeof setTimeout>
  private ready = false
  private writing = false
  private retries = 0

  constructor(
    private readonly save: () => Promise<void>,
    private readonly onError: (error: unknown) => void,
    private readonly canSave?: () => boolean,
  ) {}

  schedule(delay = currentAutosaveIdleMs()) {
    this.cancel()
    if (!currentAutoSaveEnabled()) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (!currentAutoSaveEnabled()) return
      this.ready = true
      this.scheduleIdleDrain()
    }, delay)
  }

  cancel() {
    clearTimeout(this.timer)
    this.timer = undefined
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    if (this.idleHandle !== undefined && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(this.idleHandle)
    }
    this.idleHandle = undefined
    this.ready = false
    this.retries = 0
  }

  private scheduleRetry() {
    if (this.retryTimer !== undefined) return
    const delay = Math.min(AUTOSAVE_RETRY_MAX_MS, AUTOSAVE_RETRY_BASE_MS * 2 ** this.retries)
    this.retries += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      if (this.ready) this.scheduleIdleDrain()
    }, delay)
  }

  private scheduleIdleDrain() {
    if (!currentAutoSaveEnabled()) { this.cancel(); return }
    if (!this.ready || this.writing) return
    if (this.canSave && !this.canSave()) {
      this.timer = setTimeout(() => {
        this.timer = undefined
        if (this.ready) this.scheduleIdleDrain()
      }, 250)
      return
    }
    if (typeof requestIdleCallback === 'function') {
      this.idleHandle = requestIdleCallback(() => {
        this.idleHandle = undefined
        if (this.canSave && !this.canSave()) {
          if (this.ready) this.scheduleIdleDrain()
          return
        }
        void this.drain()
      }, { timeout: 500 })
      return
    }
    void this.drain()
  }

  private async drain() {
    if (!this.ready || this.writing) return
    if (!currentAutoSaveEnabled()) { this.cancel(); return }
    if (this.canSave && !this.canSave()) {
      this.scheduleIdleDrain()
      return
    }
    this.ready = false
    this.writing = true
    try {
      await this.save()
      this.retries = 0
    } catch (error) {
      this.onError(error)
      if (this.retries < AUTOSAVE_MAX_RETRIES) {
        this.ready = true
        this.scheduleRetry()
      }
    } finally {
      this.writing = false
      if (this.ready && this.retryTimer === undefined) this.scheduleIdleDrain()
    }
  }
}
