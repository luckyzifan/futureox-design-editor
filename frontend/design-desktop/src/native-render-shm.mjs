// Opt-in FRS1 replies (CORE_FRAME_TRANSPORT=shm). The host preallocates a slot
// file, the renderer stores raw RGBA there, and stdout carries only a 12-byte
// header plus metadata. Control replies (loaded/stats/error) keep the FRB1 wire
// and never carry pixels. Pixel bytes are read from the slot afterwards, so
// this reader stops at the metadata boundary and never buffers a frame here.
import { closeSync, ftruncateSync, mkdtempSync, openSync, read as readAt } from 'node:fs'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { MAX_METADATA_BYTES, MAX_RGBA_BYTES, range, readUInt32LE } from './native-render-frame.mjs'
import { createHostErrorReporter } from './host-error-log.mjs'
const reportHostError = createHostErrorReporter()
const METADATA_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const MAX_PARTS = 65536
// The host preallocates exactly one maximum frame, matching MAX_RGBA_BYTES.
export const FRAME_SLOT_BYTES = MAX_RGBA_BYTES
export { MAX_METADATA_BYTES, MAX_RGBA_BYTES }

export function createFrameSlot() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'futureox-shm-'))
  const file = path.join(dir, 'frame.rgba')
  let fd
  try {
    fd = openSync(file, 'w+')
    ftruncateSync(fd, FRAME_SLOT_BYTES)
  } catch (error) {
    void releaseFrameSlot({ dir, fd })
    throw error
  }
  return { dir, path: file, fd }
}

export async function releaseFrameSlot({ fd, dir }, { reportError = reportHostError } = {}) {
  if (fd !== undefined) { try { closeSync(fd) } catch {} }
  // Windows can hold the handle briefly after the renderer exits.
  try { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) }
  catch { reportError('native-render-shm-cleanup') }
}

/** The wire parser has checked the dimensions and the maximum allocation. */
export function readFrameSlot({ fd }, bytes, isCurrent) {
  // Exact unpooled backing store; resolves only once all `bytes` are read from fd.
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > FRAME_SLOT_BYTES) {
    return Promise.reject(new Error('Native render payload exceeds limit'))
  }
  if (bytes === 0) {
    return isCurrent() ? Promise.resolve(new Uint8Array(0)) : Promise.reject(new Error('Bridge stopped'))
  }
  const target = new Uint8Array(Buffer.allocUnsafeSlow(bytes).buffer, 0, bytes)
  return new Promise((resolve, reject) => {
    let offset = 0
    const step = () => {
      if (!isCurrent()) { reject(new Error('Bridge stopped')); return }
      readAt(fd, target, offset, bytes - offset, offset, (error, read) => {
        if (error) { reject(error); return }
        if (!read) { reject(new Error('Incomplete native render frame')); return }
        offset += read
        if (offset === bytes) { resolve(target); return }
        step()
      })
    }
    step()
  })
}

export class NativeRenderShmFrame {
  constructor() { this.parts = []; this.received = 0; this.expected = undefined }
  append(chunk) {
    if (!chunk.length) return false
    this.received += chunk.length
    if (this.received > 12 + MAX_METADATA_BYTES || this.parts.length >= MAX_PARTS) throw Error('Native render frame exceeds limit')
    this.parts.push(chunk)
    if (!this.expected && this.received >= 12) {
      const header = range(this.parts, 0, 12)
      const frame = header[0] === 0x46 && header[1] === 0x52 && header[2] === 0x53 && header[3] === 0x31
      if (!frame && !(header[0] === 0x46 && header[1] === 0x52 && header[2] === 0x42 && header[3] === 0x31)) throw Error('Invalid native render protocol')
      const metadata = readUInt32LE(header, 4), binary = readUInt32LE(header, 8)
      if (!metadata || metadata > MAX_METADATA_BYTES || binary > MAX_RGBA_BYTES) throw Error('Native render payload exceeds limit')
      // Only an FRS1 frame may declare pixels; anything else stays on the wire.
      if (!frame && binary) throw Error('Unexpected native render payload')
      this.expected = { metadata, binary, total: 12 + metadata }
    }
    if (!this.expected || this.received < this.expected.total) return false
    if (this.received !== this.expected.total) throw Error('Unexpected native render bytes')
    return true
  }
  // Returns the validated metadata plus the slot byte count (0 for controls).
  decode({ session, id, kind }) {
    if (!this.expected || this.received !== this.expected.total) throw Error('Incomplete native render frame')
    const result = JSON.parse(METADATA_DECODER.decode(range(this.parts, 12, this.expected.metadata)))
    if (!result || result.session !== session || result.id !== id) throw Error('Native render sequence mismatch')
    if (result.type !== kind && result.type !== 'error') throw Error('Unexpected native render response')
    if (result.type !== 'frame') {
      if (this.expected.binary || result.encoding !== undefined || result.rgba !== undefined) throw Error('Unexpected native render payload')
      return { reply: result, pixels: 0 }
    }
    if (result.rgba !== undefined || !result.stats || typeof result.stats !== 'object' || Array.isArray(result.stats) || result.encoding !== 'rgba8' || !Number.isSafeInteger(result.width) || !Number.isSafeInteger(result.height) || result.width <= 0 || result.height <= 0 || result.width * result.height * 4 !== this.expected.binary) throw Error('Invalid native render pixels')
    return { reply: result, pixels: this.expected.binary }
  }
}
