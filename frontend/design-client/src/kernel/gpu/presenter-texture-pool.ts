/** Per-presenter capture attachments keyed by their exact texture and binding
 * contract. A future checkout always clears the whole attachment, including
 * every carried sample layer, before exposing its handle. No document, content
 * proof, serial or tile handle crosses a checkout. */
export type PresenterTextureKey = {
  width: number
  height: number
  format: GPUTextureFormat
  linear: boolean
  samples: 1 | 4
  usage: number
  layout: GPUBindGroupLayout
}

export type PresenterTextureAttachment = {
  key: PresenterTextureKey
  texture: GPUTexture
  view: GPUTextureView
  bind: GPUBindGroup
  bytes: number
}

type Refs = { texture: GPUTexture; view: GPUTextureView; bind: GPUBindGroup }
type Entry = { key?: PresenterTextureKey; refs?: Refs; bytes: number; retain: boolean }

const sameKey = (a: PresenterTextureKey, b: PresenterTextureKey) =>
  a.width === b.width && a.height === b.height && a.format === b.format &&
  a.linear === b.linear && a.samples === b.samples && a.usage === b.usage && a.layout === b.layout

export class PresenterTexturePool {
  private readonly pending = new Set<Entry>()
  private readonly idle: Entry[] = []
  private held = 0
  private ready = 0
  private readonly limit: number

  constructor(budget: number) {
    this.limit = Math.min(16 * 1024 * 1024, Math.floor(budget / 16))
  }

  // Pending allocations are still charged by the presenter's retiring ledger.
  get bytes() { return this.ready }

  take(key: PresenterTextureKey) {
    const i = this.idle.findIndex(entry =>
      entry.key !== undefined && entry.refs !== undefined && sameKey(entry.key, key))
    if (i < 0) return
    const [entry] = this.idle.splice(i, 1)
    const refs = entry?.refs, stored = entry?.key
    if (!entry || !refs || !stored) return
    this.ready -= entry.bytes
    this.held -= entry.bytes
    entry.refs = undefined
    entry.key = undefined
    return { key: stored, texture: refs.texture, view: refs.view, bind: refs.bind, bytes: entry.bytes }
  }

  /** Return a completion callback for the exact queue prefix retiring this
   * handle. Neither a timer nor a later allocation can make it reusable. */
  retire(attachment: PresenterTextureAttachment) {
    const { texture, view, bind, bytes } = attachment
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > this.limit) return
    if (this.held - this.ready + bytes > this.limit || this.pending.size >= 8) return
    while (this.held + bytes > this.limit || this.idle.length + this.pending.size >= 8) {
      if (!this.idle.length) return
      this.evictIdle()
    }
    const entry: Entry = {
      key: { ...attachment.key }, refs: { texture, view, bind }, bytes, retain: true,
    }
    this.held += bytes
    this.pending.add(entry)
    return () => {
      if (!this.pending.delete(entry)) return
      if (!entry.retain) {
        this.held -= entry.bytes
        this.release(entry)
        return
      }
      this.idle.push(entry)
      this.ready += entry.bytes
    }
  }

  trim(bytes: number) {
    if (!(bytes > 0)) return
    while (this.idle.length && bytes > 0) {
      const entry = this.idle.shift()
      if (!entry) break
      this.ready -= entry.bytes
      this.held -= entry.bytes
      bytes -= entry.bytes
      this.release(entry)
    }
  }

  /** Drop idle attachments and discard pending ones only after their exact
   * queue completion callback. In-flight textures are never destroyed early. */
  reclaim() {
    this.trim(this.ready)
    for (const entry of this.pending) entry.retain = false
  }

  clear() {
    for (const entry of this.idle.splice(0)) {
      this.ready -= entry.bytes
      this.held -= entry.bytes
      this.release(entry)
    }
    for (const entry of this.pending) {
      this.held -= entry.bytes
      this.release(entry)
    }
    this.pending.clear()
    this.held = 0
    this.ready = 0
  }

  private evictIdle() {
    const entry = this.idle.shift()
    if (!entry) return
    this.ready -= entry.bytes
    this.held -= entry.bytes
    this.release(entry)
  }

  private release(entry: Entry) {
    const refs = entry.refs
    entry.refs = undefined
    entry.key = undefined
    refs?.texture.destroy()
  }
}
