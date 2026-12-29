import { detachArrayBuffer } from '../replace-root-document-id'

/** Choose the buffer handed to the main-thread transfer for a finished tile.
 * Cached witnesses retain their original CPU payloads across requests, so only
 * retained entries need a defensive copy. A fresh readback is owned by this
 * worker result and can transfer its owning ArrayBuffer without another copy;
 * GPU MAP_READ staging reuse is independent (`VITE_DESIGN_READBACK_STAGING_POOL`). */
export function transferableTileBuffer(
  buffer: ArrayBufferLike | undefined,
  retained: boolean,
): ArrayBuffer | undefined {
  if (buffer === undefined) return undefined
  if (!(buffer instanceof ArrayBuffer)) return new Uint8Array(buffer).slice().buffer
  return retained ? buffer.slice(0) : buffer
}

/** Transfer a just-produced byte tile without copying when it owns its whole
 * non-shared ArrayBuffer. Subviews, pooled storage and SharedArrayBuffer keep
 * the defensive exact copy so the sender never detaches or aliases its source. */
export function ownedTileBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = bytes.buffer
  if (buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === buffer.byteLength) return buffer
  return new Uint8Array(bytes).buffer
}

/** Consume a fresh, transferable page result. Blob snapshots synchronously.
 * Release our copy before posting the preview, even if that snapshot fails. */
export function snapshotPagePng(bytes: Uint8Array): Blob {
  const buffer = ownedTileBuffer(bytes)
  try {
    return new Blob([buffer], { type: 'image/png' })
  } finally {
    detachArrayBuffer(buffer)
  }
}
