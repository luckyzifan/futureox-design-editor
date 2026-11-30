/** Pass order for the variable-radius backdrop tent and Gaussian ramps.
 * Matches the CPU filter: run the axis the radius changes along first.
 * `a` and `b` are the composite-field coefficients. An exact tie stays
 * horizontal then vertical. */
export function progressiveBackdropAxes(a: number, b: number): readonly [0 | 1, 0 | 1] {
  return Math.abs(b) > Math.abs(a) ? [1, 0] : [0, 1]
}

function splitFloat32(value: number): readonly [number, number] {
  const hi = Math.fround(value)
  return [hi, Math.fround(value - hi)]
}

export function progressiveGaussianAnchors(
  matrix: readonly number[],
  start: readonly [number, number],
  end: readonly [number, number],
  origin: readonly [number, number] = [0, 0],
) {
  const p0x = matrix[0] * start[0] + matrix[2] * start[1] + matrix[4] - origin[0]
  const p0y = matrix[1] * start[0] + matrix[3] * start[1] + matrix[5] - origin[1]
  const p1x = matrix[0] * end[0] + matrix[2] * end[1] + matrix[4] - origin[0]
  const p1y = matrix[1] * end[0] + matrix[3] * end[1] + matrix[5] - origin[1]
  const [p0HiX, p0LoX] = splitFloat32(p0x)
  const [p0HiY, p0LoY] = splitFloat32(p0y)
  const [p1HiX, p1LoX] = splitFloat32(p1x)
  const [p1HiY, p1LoY] = splitFloat32(p1y)
  return {
    p0: [p0HiX, p0HiY, p0LoX, p0LoY] as const,
    p1Hi: [p1HiX, p1HiY] as const,
    p1Lo: [p1LoX, p1LoY] as const,
  }
}
