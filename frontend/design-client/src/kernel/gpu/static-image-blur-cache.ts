import { exactBlendLattice } from './effect-region'
import { TILE_SIDE } from '../tile-cache'
import type { Rect, Texture } from './types'

export const STATIC_IMAGE_BLUR_CACHE_BYTES = 17 * 1024 * 1024
const MAX_ENTRIES = 1
/** A performance-only admission rule: retain the complete large tile, never
 * its narrow capture-edge pieces. It does not replace any source/halo proof. */
export function largeStaticImageBlurWindow(r: Rect, nativeOutput?: Rect): boolean {
  return !!nativeOutput && nativeOutput.w === TILE_SIDE + 2 && nativeOutput.h === TILE_SIDE + 2 &&
    exactBlendLattice([r, nativeOutput]) && r.w >= 1024 && r.h >= 1024 && r.w * r.h * 16 <= STATIC_IMAGE_BLUR_CACHE_BYTES
}
type Plane = { texture: Texture; rect: Rect }
declare const sourceBrand: unique symbol
export type StaticImageBlurSource = { readonly [sourceBrand]: true }
type Source = { texture: Texture; resource: unknown; width: number; height: number; proof: object; uri: string; policy: string }
type Entry = { source: StaticImageBlurSource; key: string; input: Rect; plane: Plane; epoch: number;
  lastUseEpoch: number; accepted: boolean; ready: boolean; retired: boolean; readers: number }
const same = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h

/** Exact same-window results only. The renderer registers sources after an
 * actual managed upload and stages only a native-axis-certified full-support
 * blur. Neither packet declarations nor public finite flags mint identities.
 * All planes stay in the renderer's ordinary 256 MiB ledger. */
export class StaticImageBlurCache {
  private sources = new WeakMap<Texture, StaticImageBlurSource>()
  private proofs = new WeakMap<StaticImageBlurSource, Source>()
  private entries: Entry[] = []
  private context?: string
  private completedEpoch = 0
  constructor(private release: (plane: Plane) => void,
    private currentProof: (texture: Texture) => object | undefined) {}
  registerUpload(texture: Texture, proof: object, uri: string, policy: string): StaticImageBlurSource | undefined {
    if (!uri || !policy || this.currentProof(texture) !== proof) return
    this.retireSource(texture)
    const source = Object.freeze({}) as StaticImageBlurSource
    this.sources.set(texture, source); this.proofs.set(source, { texture, resource: texture.resource,
      width: texture.width, height: texture.height, proof, uri, policy })
    return source
  }
  source(texture: Texture, uri: string, policy: string): StaticImageBlurSource | undefined {
    const token = this.sources.get(texture), source = token && this.proofs.get(token)
    // URI already is an immutable complete string. Equality binds every byte,
    // including ICC/EXIF, without serializing it into another large string.
    if (!source || source.uri !== uri || source.policy !== policy) return
    if (!this.valid(token!)) { this.retireSource(texture); return }
    return token
  }
  private valid(source: StaticImageBlurSource) {
    const proof = this.proofs.get(source)
    return !!proof && this.sources.get(proof.texture) === source && proof.texture.resource === proof.resource &&
      proof.texture.width === proof.width && proof.texture.height === proof.height && this.currentProof(proof.texture) === proof.proof
  }
  get bytes() {
    let sum = 0
    for (const entry of this.entries) sum += entry.plane.texture.bytes
    return sum
  }
  get count() {
    let count = 0
    for (const entry of this.entries) if (!entry.retired) count++
    return count
  }
  get pinnedSourceBytes() {
    let sum = 0
    for (let index = 0; index < this.entries.length; index++) {
      const texture = this.proofs.get(this.entries[index].source)?.texture
      if (!texture) continue
      let seen = false
      for (let prior = 0; prior < index; prior++) {
        if (this.proofs.get(this.entries[prior].source)?.texture === texture) { seen = true; break }
      }
      if (!seen) sum += texture.bytes
    }
    return sum
  }
  has(texture: Texture) {
    for (const entry of this.entries) if (entry.plane.texture === texture) return true
    return false
  }
  pinsSource(texture: Texture) {
    for (const entry of this.entries) if (this.proofs.get(entry.source)?.texture === texture) return true
    return false
  }
  private removeEntry(entry: Entry) {
    const entries = this.entries
    let write = 0
    for (let read = 0; read < entries.length; read++) {
      const candidate = entries[read]
      if (candidate !== entry) entries[write++] = candidate
    }
    entries.length = write
  }
  private retire(entry: Entry) {
    entry.retired = true
    if (entry.readers || entry.lastUseEpoch > this.completedEpoch) return
    this.removeEntry(entry)
    this.release(entry.plane)
  }
  retireSource(texture: Texture) {
    this.sources.delete(texture)
    for (let index = 0; index < this.entries.length;) {
      const entry = this.entries[index]
      if (this.proofs.get(entry.source)?.texture === texture) this.retire(entry)
      if (this.entries[index] === entry) index++
    }
  }
  begin(context: string | undefined, completedEpoch?: number) {
    if (this.context !== context) { this.clear(); this.context = context }
    for (let index = 0; index < this.entries.length;) {
      const entry = this.entries[index]
      if (!entry.accepted) this.retire(entry)
      if (this.entries[index] === entry) index++
    }
    this.promote(completedEpoch)
  }
  collect(completedEpoch?: number) { this.promote(completedEpoch) }
  private promote(completedEpoch?: number) {
    if (Number.isSafeInteger(completedEpoch)) this.completedEpoch = Math.max(this.completedEpoch, completedEpoch!)
    const initial = this.entries.length
    for (let index = 0, visited = 0; visited < initial && index < this.entries.length; visited++) {
      const entry = this.entries[index]
      if (entry.retired || !this.valid(entry.source)) this.retire(entry)
      else if (entry.accepted && this.completedEpoch >= entry.epoch) entry.ready = true
      if (this.entries[index] === entry) index++
    }
  }
  borrow(source: StaticImageBlurSource, key: string, input: Rect, output: Rect, completedEpoch?: number, readEpoch?: number) {
    this.promote(completedEpoch)
    if (!Number.isSafeInteger(readEpoch) || readEpoch! <= 0) return
    let entry: Entry | undefined
    for (const candidate of this.entries) if (!candidate.retired && candidate.ready && candidate.source === source &&
      candidate.key === key && same(candidate.input, input) && same(candidate.plane.rect, output)) { entry = candidate; break }
    if (!entry) return
    entry.readers++
    entry.lastUseEpoch = Math.max(entry.lastUseEpoch, readEpoch!)
    this.removeEntry(entry)
    this.entries.push(entry)
    let released = false
    return { plane: entry.plane, release: () => {
      if (released) return
      released = true; entry.readers--
      if (entry.retired) this.retire(entry)
    } }
  }
  stage(source: StaticImageBlurSource, key: string, input: Rect, plane: Plane, epoch?: number): boolean {
    const r = plane.rect, texture = plane.texture
    if (!this.context || !this.valid(source) || !key || !exactBlendLattice([input, r]) ||
      input.w <= 0 || input.h <= 0 || r.w <= 0 || r.h <= 0 || r.x < input.x || r.y < input.y ||
      r.x + r.w > input.x + input.w || r.y + r.h > input.y + input.h ||
      texture.width !== r.w || texture.height !== r.h || texture.bytes !== r.w * r.h * 16 ||
      texture.bytes > STATIC_IMAGE_BLUR_CACHE_BYTES || this.has(texture) ||
      !Number.isSafeInteger(epoch) || epoch! <= 0) return false
    for (let index = 0; index < this.entries.length;) {
      const entry = this.entries[index]
      if (entry.source === source && entry.key === key && same(entry.input, input) && same(entry.plane.rect, r))
        this.retire(entry)
      if (this.entries[index] === entry) index++
    }
    while (this.bytes + texture.bytes > STATIC_IMAGE_BLUR_CACHE_BYTES || this.entries.length >= MAX_ENTRIES) {
      let old: Entry | undefined
      for (const entry of this.entries) if (!entry.readers && entry.lastUseEpoch <= this.completedEpoch) { old = entry; break }
      if (!old) return false
      this.retire(old)
    }
    this.entries.push({ source, key, input: { ...input }, plane: { texture, rect: { ...r } }, epoch: epoch!,
      lastUseEpoch: epoch!, accepted: false, ready: false, retired: false, readers: 0 })
    return true
  }
  finish(success: boolean, completedEpoch?: number) {
    for (let index = 0; index < this.entries.length;) {
      const entry = this.entries[index]
      if (!entry.accepted) {
        if (success) entry.accepted = true
        else this.retire(entry)
      }
      if (this.entries[index] === entry) index++
    }
    this.promote(completedEpoch)
  }
  /** Pressure may retire optional results, but cannot pool a currently borrowed
   * plane/source before its last queued read. No allocation occurs here. */
  clear() {
    for (let index = 0; index < this.entries.length;) {
      const entry = this.entries[index]
      this.retire(entry)
      if (this.entries[index] === entry) index++
    }
  }
  /** Unpublished results from this still-encoding frame may return to the
   * ordered render-target pool under pressure. Their producer/merge marked
   * them used; the renderer must fence before destroying that current pool.
   * Completed/previous-frame entries and borrowed reads never use this seam. */
  discardPending(epoch?: number) {
    if (!Number.isSafeInteger(epoch) || epoch! <= 0) return
    for (let index = 0; index < this.entries.length;) {
      const entry = this.entries[index]
      if (!entry.accepted && !entry.readers && entry.epoch === epoch) {
        entry.lastUseEpoch = 0
        this.retire(entry)
      }
      if (this.entries[index] === entry) index++
    }
  }
  /** Renderer/device teardown owns all remaining commands and resources. */
  dispose() {
    const entries = this.entries; this.entries = []
    for (const entry of entries) this.release(entry.plane)
  }
}
