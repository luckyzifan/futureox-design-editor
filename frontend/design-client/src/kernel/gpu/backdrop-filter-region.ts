import type { Rect } from './types'

type Address = { a: number; b: number; part: number }
function addressInto(out: Address, point: number, origin: number, size: number) {
  const f = Math.fround, o = f(origin)
  const clamped = Math.max(f(o + .5), Math.min(f(f(o + size) - .5), point))
  const q = f(f(clamped - o) - .5), floor = Math.floor(q), part = f(q - floor)
  const base = f(f(floor + o) + .5)
  out.a = Math.floor(f(base - o))
  out.b = Math.floor(f(f(base + 1) - o))
  out.part = part
}
function sameAddress(a: number, b: number, oldSize: number, size: number, offset: number) {
  return a < 0 || a >= oldSize ? b < 0 || b >= size : a === b + offset && b >= 0 && b < size
}
function axisPreservesLattice(oldOrigin: number, oldSize: number, origin: number, size: number,
  start: number, length: number, offset: number): boolean {
  const f = Math.fround, old: Address = { a: 0, b: 0, part: 0 }, next: Address = { a: 0, b: 0, part: 0 }
  for (let pixel = 0; pixel < length; pixel++) {
    const point = f(start + pixel + .5)
    addressInto(old, point, oldOrigin, oldSize)
    addressInto(next, point, origin, size)
    // A zero-weight neighbour at the original physical edge is outside in
    // both paths. Its range is intentionally compared before textureLoad.
    if (!Object.is(old.part, next.part) || !sameAddress(old.a, next.a, oldSize, size, offset) ||
        !sameAddress(old.b, next.b, oldSize, size, offset)) return false
  }
  return true
}

/** Preserve the captured texture's pixel lattice. The caller still uses the
 * original mode27 clamp/resample; include its bilinear neighbours and a two
 * pixel conservative guard, clipping only at the real capture edges. */
export function backdropFilterRegion(input: Rect, required: readonly number[] | undefined): Rect | undefined {
  if (!required || required.length !== 4) return
  for (const key in input) if (Object.hasOwn(input, key) && !Number.isFinite((input as unknown as Record<string, unknown>)[key])) return
  for (let index = 0; index < 4; index++) if (!Number.isFinite(required[index])) return
  if (!Number.isSafeInteger(input.w) || input.w <= 0 || input.w > 16384 ||
      !Number.isSafeInteger(input.h) || input.h <= 0 || input.h > 16384 ||
      Math.abs(input.x) > 1048576 || Math.abs(input.y) > 1048576) return
  for (let index = 0; index < 4; index++) {
    const value = required[index]
    if (!Number.isSafeInteger(value) || Math.abs(value) > 1048576) return
  }
  if (required[2] <= 0 || required[3] <= 0 || required[2] > 16384 || required[3] > 16384) return
  const rangeStart = (origin: number, size: number, start: number) =>
    Math.min(size - 1, Math.max(0, Math.floor(start - origin) - 2))
  const left = rangeStart(input.x, input.w, required[0])
  const right = Math.min(input.w, Math.max(left + 1, Math.ceil(required[0] + required[2] - input.x) + 2))
  const top = rangeStart(input.y, input.h, required[1])
  const bottom = Math.min(input.h, Math.max(top + 1, Math.ceil(required[1] + required[3] - input.y) + 2))
  const output = { x: input.x + left, y: input.y + top, w: right - left, h: bottom - top }
  // Mode27's bilinear weights are authored by its original binary32 global
  // addressing. Equal double-precision lattice offsets alone are insufficient:
  // check the actual clamped q/frac and neighbour textureLoad addresses for
  // every consumed pixel centre on each separable axis. A miss keeps the old
  // full-capture path; no phase is rounded to make the certificate pass.
  if (!axisPreservesLattice(input.x, input.w, output.x, output.w, required[0], required[2], left)) return
  if (!axisPreservesLattice(input.y, input.h, output.y, output.h, required[1], required[3], top)) return
  return output
}
