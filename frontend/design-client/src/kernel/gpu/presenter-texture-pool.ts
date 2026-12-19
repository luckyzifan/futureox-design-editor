/** Per-presenter, SDR, single-sample render attachments only. A future
 * checkout always clears the whole attachment before exposing its handle.
 * No document, content proof, serial or tile handle crosses a checkout. */
type Attachment = { texture: GPUTexture; bind: GPUBindGroup; bytes: number }

export class PresenterTexturePool {
  private readonly pending = new Set<Attachment>()
  private readonly idle: Attachment[] = []
  private held = 0
  private ready = 0
  private readonly limit: number

  constructor(budget: number) {
    this.limit = Math.min(16 * 1024 * 1024, Math.floor(budget / 16))
  }

  // Pending allocations are still charged by the presenter's retiring ledger.
  get bytes() { return this.ready }

  take(width: number, height: number) {
    const i = this.idle.findIndex(t => t.texture.width === width && t.texture.height === height)
    if (i < 0) return
    const [entry] = this.idle.splice(i, 1)
    this.ready -= entry.bytes
    this.held -= entry.bytes
    return entry
  }

  /** Return a completion callback for the exact queue prefix retiring this
   * handle. Neither a timer nor a later allocation can make it reusable. */
  retire({ texture, bind, bytes }: Attachment) {
    if (this.held + bytes > this.limit || this.idle.length + this.pending.size >= 8) return
    const entry = { texture, bind, bytes }
    this.held += bytes
    this.pending.add(entry)
    return () => {
      if (!this.pending.delete(entry)) return
      this.idle.push(entry)
      this.ready += bytes
    }
  }

  trim(bytes: number) {
    while (this.idle.length && bytes > 0) {
      const entry = this.idle.shift()
      if (!entry) break
      this.held -= entry.bytes
      this.ready -= entry.bytes
      bytes -= entry.bytes
      entry.texture.destroy()
    }
  }

  clear() {
    this.trim(this.ready)
    for (const entry of this.pending) entry.texture.destroy()
    this.pending.clear()
    this.held = 0
  }
}
