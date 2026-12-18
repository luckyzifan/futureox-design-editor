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
