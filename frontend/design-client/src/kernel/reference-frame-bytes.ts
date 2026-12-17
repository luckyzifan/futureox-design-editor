/** Borrow the worker's transferred range only for a synchronous, full RGBA8
 * overwrite. No reference to this view survives putImageData. */
export function referenceFrameBytes(bytes: Uint8Array, width: number, height: number) {
  if (!(bytes.buffer instanceof ArrayBuffer) || bytes.byteLength !== width * height * 4 ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0)
    return undefined
  return new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}
