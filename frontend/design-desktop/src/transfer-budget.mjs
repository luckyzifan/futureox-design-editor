// Count wire payloads reserved concurrently by Electron's host, renderer
// preparation sessions, native render, and SQLite sidecars. This is an
// admission bound, not a measurement of resident memory. Existing per-lane
// caps and document admission always apply, including to small control frames.
import { DOCUMENT_TRANSFER_BYTES, assertDocumentSerialization } from './document-capacity.mjs'

const MiB = 1024 * 1024
export const MAX_LANE_BYTES = DOCUMENT_TRANSFER_BYTES + 8 * MiB

export class DesktopTransferBudget {
  #limit
  #bytes = 0
  #normal
  #encoded = new WeakMap()
  constructor(rendererBudgetBytes) {
    if (!Number.isSafeInteger(rendererBudgetBytes) || rendererBudgetBytes <= 0)
      throw new TypeError('Invalid desktop transfer allowance')
    // Always admit one otherwise valid full document in isolation. Even on
    // large hosts, allow at most two such concurrent data lanes.
    this.#limit = this.#normal = Math.max(MAX_LANE_BYTES,
      Math.min(2 * MAX_LANE_BYTES, Math.floor(rendererBudgetBytes / 4)))
  }
  get bytes() { return this.#bytes }
  get limit() { return this.#limit }
  pressure(level) {
    if (level === 'none') this.#limit = this.#normal
    else if (level === 'elevated') this.#limit = Math.floor((this.#normal + MAX_LANE_BYTES) / 2)
    else if (level === 'over') this.#limit = MAX_LANE_BYTES
    else throw new TypeError('Invalid desktop pressure level')
    // Changing the cap never revokes or resets an in-flight reservation.
  }
  // A compressed input can inflate to the full admitted working set. Its
  // caller cannot declare a smaller charge. Uncompressed text has a known
  // UTF-8 size and the envelope excludes the document itself.
  async encodeWrite(codec, sidecar, id, method, params, input, textBytes) {
    if (textBytes !== undefined && (!Number.isSafeInteger(textBytes) || textBytes < 0))
      throw new TypeError('Invalid desktop transfer size')
    const responseBytes = typeof sidecar?.responseReservation === 'function'
      ? sidecar.responseReservation(method) : 0
    const requestBytes = textBytes === undefined ? DOCUMENT_TRANSFER_BYTES : Math.min(DOCUMENT_TRANSFER_BYTES,
      textBytes + assertDocumentSerialization({ id, method, params: { ...params, document: null }, scheduling: true },
        DOCUMENT_TRANSFER_BYTES))
    const bytes = Math.max(requestBytes, Number.isSafeInteger(responseBytes) && responseBytes > 0 ? responseBytes : 0)
    const release = this.reserve(bytes)
    let receipt
    try {
      const encoded = await codec.encodeRequest(id, method, { ...params, ...input })
      // Handoff is synchronous and scoped to the exact owned Buffer. No
      // renderer fields or stale receipts can pay for another operation.
      if (release) {
        receipt = { bytes, release, claimed: false, frame: encoded.frame }
        this.#encoded.set(encoded.frame, receipt)
      }
      return sidecar.requestFrame(method, id, encoded.frame, encoded.wireBytes)
    } finally {
      if (receipt) this.#encoded.delete(receipt.frame)
      if (!receipt?.claimed) release?.()
    }
  }
  reserve(bytes, frame) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new TypeError('Invalid desktop transfer size')
    const receipt = frame && this.#encoded.get(frame)
    if (receipt) {
      if (receipt.claimed) throw new Error('Invalid desktop frame reservation')
      if (bytes <= receipt.bytes) {
        receipt.claimed = true
        return receipt.release
      }
      if (bytes > MAX_LANE_BYTES)
        throw Object.assign(Error('Desktop transfer capacity busy'), { code: 'BUSY', recoverable: true })
      const delta = bytes - receipt.bytes
      if (delta > this.#limit - this.#bytes)
        throw Object.assign(Error('Desktop transfer capacity busy'), { code: 'BUSY', recoverable: true })
      this.#bytes += delta
      receipt.claimed = true
      let deltaLive = true
      return () => {
        if (deltaLive) {
          deltaLive = false
          this.#bytes -= delta
        }
        receipt.release()
      }
    }
    // Leave room for control/cancel and bounded 512 KiB scene reads. Lane
    // admission still counts these even if a large transfer fills the pool.
    if (bytes < MiB) return
    if (bytes > MAX_LANE_BYTES || bytes > this.#limit - this.#bytes)
      throw Object.assign(Error('Desktop transfer capacity busy'), { code: 'BUSY', recoverable: true })
    this.#bytes += bytes
    let live = true
    return () => {
      if (!live) return
      live = false
      this.#bytes -= bytes
    }
  }
}
