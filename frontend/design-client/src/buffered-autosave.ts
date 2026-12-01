export const AUTOSAVE_IDLE_MS = 3000

/** Keep one trailing save request while the current snapshot is being written. */
export class BufferedAutosave {
  private timer?: ReturnType<typeof setTimeout>
  private idleHandle?: number
  private ready = false
  private writing = false

  constructor(
    private readonly save: () => Promise<void>,
    private readonly onError: (error: unknown) => void,
    private readonly canSave?: () => boolean,
  ) {}

  schedule(delay = AUTOSAVE_IDLE_MS) {
    this.cancel()
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.ready = true
      this.scheduleIdleDrain()
    }, delay)
  }

  cancel() {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.idleHandle !== undefined && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(this.idleHandle)
    }
    this.idleHandle = undefined
    this.ready = false
  }

  private scheduleIdleDrain() {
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
    if (this.canSave && !this.canSave()) {
      this.scheduleIdleDrain()
      return
    }
    this.ready = false
    this.writing = true
    try {
      await this.save()
    } catch (error) {
      this.onError(error)
    } finally {
      this.writing = false
      if (this.ready) this.scheduleIdleDrain()
    }
  }
}
