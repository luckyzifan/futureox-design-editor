const normalizedByte = Float32Array.from({ length: 256 }, (_, i) => i / 255)

export function unorm8ToFloat32(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const values = new Float32Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) values[i] = normalizedByte[bytes[i]]
  return values
}

/** Straight 8-bit RGBA from a linear-light readback: half-up of the clamped
 * value times 255, for every input including NaN and infinity. Byte for byte
 * what Uint8Array.from with a mapping callback produced, without a callback
 * per element on the release path of the WebGL fallback. */
export function linearToStraightRgba8(linear: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(linear.length)
  for (let i = 0; i < linear.length; i++)
    bytes[i] = Math.round(Math.max(0, Math.min(1, linear[i])) * 255)
  return bytes
}

/** Tight copy of a mapped readback. bytesPerRow is padded to 256 bytes, so a
 * padded row set is copied row by row; a row that is already tight, so that
 * the padding would be empty, is one copy of the whole range. */
export function packReadbackRows(
  raw: Uint8Array, stride: number, rowBytes: number, rows: number,
): Uint8Array<ArrayBuffer> {
  const packed = new Uint8Array(rowBytes * rows)
  if (stride === rowBytes) packed.set(raw.subarray(0, rowBytes * rows))
  else for (let y = 0; y < rows; y++) packed.set(raw.subarray(y * stride, y * stride + rowBytes), y * rowBytes)
  return packed
}

// Keep multiplication in byte space so UNORM normalization cannot perturb ties.
function roundEven(v: number) {
  const lo = Math.floor(v),
    fraction = v - lo
  return fraction < 0.5 ? lo : fraction > 0.5 ? lo + 1 : lo + (lo % 2)
}
export function solidRgba8(rgb: number[], opacity: number): number[] {
  const alpha = Math.fround(Math.max(0, Math.min(1, opacity)))
  return [
    ...rgb.map(
      (c) =>
        roundEven(Math.fround(roundEven(Math.fround(Math.max(0, Math.min(1, c)) * 255)) * alpha)) /
        255,
    ),
    roundEven(Math.fround(255 * alpha)) / 255,
  ]
}

/** Consume the Q12 minified pixel-preview output using the CPU preview's
 * integer half-up straight-alpha boundary. Ordinary display uses its own
 * measured Metal reciprocal conversion; it is intentionally unchanged. */
export function minifiedPreviewRgba8(bytes: Uint8Array): Uint8Array {
  for (let i = 0; i < bytes.length; i += 4) {
    const alpha = bytes[i + 3]
    if (!alpha) {
      bytes[i] = 0
      bytes[i + 1] = 0
      bytes[i + 2] = 0
      continue
    }
    const denom = alpha * 2
    bytes[i] = Math.min(255, Math.floor((bytes[i] * 510 + alpha) / denom))
    bytes[i + 1] = Math.min(255, Math.floor((bytes[i + 1] * 510 + alpha) / denom))
    bytes[i + 2] = Math.min(255, Math.floor((bytes[i + 2] * 510 + alpha) / denom))
  }
  return bytes
}
