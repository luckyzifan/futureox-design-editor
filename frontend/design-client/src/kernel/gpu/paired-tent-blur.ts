/**
 * Figma paired-sample tent blur (CPU-side uniform computation).
 *
 * Contract:
 * - CPU computes two uniforms: `count` (tent radius / tap count) and `blurDelta` (direction * step);
 * - GPU runs a bounded <=64 loop with early exit and analytic weights `(count - k)` (no kernel texture);
 * - adjacent tap positions are weight-interpolated so one linear fetch equals the weighted average of two taps.
 *
 * `count` matches the discrete tent variance (sigma^2 = count^2 / 12) to keep visual radius aligned
 * with CPU tent filtering; `blurDelta` sets adjacent tap spacing to 1 texel for paired sampling.
 */
export function pairedTentBlurUniforms(
  radiusPx: number,
  horizontal: boolean,
  textureSize: { width: number; height: number },
): { count: number; blurDelta: [number, number]; quad: [number, number, number, number] } {
  if (!(radiusPx > 0) || !Number.isFinite(radiusPx)) {
    throw new Error('Invalid blur radius')
  }
  // Tent sigma^2 = count^2/12; Gaussian sigma^2 = r^2/2 -> count = r * sqrt(6), clamped to 64
  const count = Math.min(64, Math.max(1, radiusPx * Math.sqrt(6)))
  const step = radiusPx / count / (horizontal ? textureSize.width : textureSize.height)
  const blurDelta: [number, number] = horizontal ? [step, 0] : [0, step]
  return {
    count,
    blurDelta,
    quad: [0, 0, 1, 1],
  }
}

/** Pure math reference: expected 1D paired-sample tent output (test-only, equivalent to per-tap tent). */
export function pairedTentSample(
  taps: Float32Array,
  count: number,
  tapIndex: number,
): number {
  // Center + symmetric [1, count] tent weight sum (matches GPU d accumulator)
  let weightSum = count
  let value = taps[tapIndex] * count
  for (let k = 1; k <= Math.floor(count); k++) {
    const w = count - k
    const minus = taps[tapIndex - k] ?? 0
    const plus = taps[tapIndex + k] ?? 0
    value += w * (minus + plus)
    weightSum += 2 * w
  }
  return value / weightSum
}

/** Figma RGBA8 scalar packing ladder (test reference):
 * two-level nested pack; unpack is a 1/255 -> 1/65025 -> 1/16581375 dot product. */
export function packScalarRgba8(b: number): [number, number, number, number] {
  const pack2 = (v: number): [number, number] => {
    const c = Math.floor(v * 255) / 255
    return [c, (v - c) * 255]
  }
  const f = pack2(b)
  const g = f[0] + f[1] / 255
  const i = pack2((b - g) * 65025)
  return [f[0], f[1], i[0], i[1]]
}
export function unpackScalarRgba8(v: [number, number, number, number]): number {
  return v[0] + v[1] / 255 + v[2] / 65025 + v[3] / 16581375
}
