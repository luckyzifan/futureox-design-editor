import type { PathMesh } from './types'

/** The two exact lookup strings `mask()` needs for one path and one sample.
 * `shape()` takes the coverage fingerprint as an argument because it may come
 * from the frame's curve words, which the path object does not own. */
export type MaskKeyPlan = {
  key(sample: number | undefined): string
  shape(sample: number | undefined, fingerprint: string): string
}

type Entry = {
  // Every value the strings were derived from. A path is compared against
  // these before reuse, so an in-place change recomputes instead of reusing.
  x: number; y: number; w: number; h: number; first: number; count: number
  rule: PathMesh['rule']; sampleCount: number | undefined
  areaFirst: number | undefined; areaCount: number | undefined
  analyticFirst: number | undefined; analyticCount: number | undefined
  rect0: number | undefined; rect1: number | undefined; rect2: number | undefined; rect3: number | undefined
  keyTail: string
  shapeTail: string
  // undefined, 0, 1, 2, 3. Other sample indices compose without a slot.
  keys: (string | undefined)[]
  shapes: (string | undefined)[]
  shapeMemo: { sample: number | undefined; fingerprint: string; key: string } | undefined
}

const cache = new WeakMap<PathMesh, Entry>()
const sampleSlot = (sample: number | undefined) =>
  sample === undefined ? 0 : Number.isInteger(sample) && sample >= 0 && sample <= 3 ? sample + 1 : -1
const sampleTag = (sample: number | undefined) => `${sample ?? 'resolved'}`

function derive(path: PathMesh): Entry {
  const { rect } = path
  const analytic = path.analyticRect
    ?.map((v, i) => Math.fround(v - (i % 2 ? rect.y : rect.x)))
    .join(',') || ''
  const program = path.area
    ? `area-${path.area.first}-${path.area.count}`
    : path.analytic
      ? `ray-${path.analytic.first}-${path.analytic.count}`
      : 'mesh'
  const kind = path.area ? 'area' : path.analytic ? 'ray' : 'mesh'
  const samples = path.sampleCount || 16
  return {
    x: rect.x, y: rect.y, w: rect.w, h: rect.h, first: path.first, count: path.count,
    rule: path.rule, sampleCount: path.sampleCount,
    areaFirst: path.area?.first, areaCount: path.area?.count,
    analyticFirst: path.analytic?.first, analyticCount: path.analytic?.count,
    rect0: path.analyticRect?.[0], rect1: path.analyticRect?.[1],
    rect2: path.analyticRect?.[2], rect3: path.analyticRect?.[3],
    // `${tag}` + tail reproduces the original template literal character for character.
    keyTail: `:${program}:${samples}:${analytic}:${path.first}:${path.count}:${path.rule}:${rect.x}:${rect.y}:${rect.w}:${rect.h}`,
    shapeTail: `:${kind}:${samples}:${analytic}:${path.rule}:${rect.w}:${rect.h}:${path.count}:`,
    keys: [undefined, undefined, undefined, undefined, undefined],
    shapes: [undefined, undefined, undefined, undefined, undefined],
    shapeMemo: undefined,
  }
}

function current(entry: Entry, path: PathMesh) {
  const { rect } = path
  return entry.x === rect.x && entry.y === rect.y && entry.w === rect.w && entry.h === rect.h &&
    entry.first === path.first && entry.count === path.count && entry.rule === path.rule &&
    entry.sampleCount === path.sampleCount && entry.areaFirst === path.area?.first &&
    entry.areaCount === path.area?.count && entry.analyticFirst === path.analytic?.first &&
    entry.analyticCount === path.analytic?.count && entry.rect0 === path.analyticRect?.[0] &&
    entry.rect1 === path.analyticRect?.[1] && entry.rect2 === path.analyticRect?.[2] &&
    entry.rect3 === path.analyticRect?.[3]
}

/** Path meshes are rebuilt only when a packet compiles, while `mask()` runs
 * for every path on every frame and every sample. The strings are the same
 * exact keys as before; only their construction is shared. No hash or
 * approximate equality takes part in a lookup. */
export function maskKeyPlan(path: PathMesh): MaskKeyPlan {
  let entry = cache.get(path)
  if (!entry || !current(entry, path)) {
    entry = derive(path)
    cache.set(path, entry)
  }
  const held = entry
  return {
    key(sample) {
      const slot = sampleSlot(sample)
      if (slot < 0) return sampleTag(sample) + held.keyTail
      return (held.keys[slot] ??= sampleTag(sample) + held.keyTail)
    },
    shape(sample, fingerprint) {
      const tag = sampleTag(sample), slot = sampleSlot(sample)
      const memo = held.shapeMemo
      if (memo && memo.sample === sample && memo.fingerprint === fingerprint) return memo.key
      const key = slot < 0 ? tag + held.shapeTail + fingerprint
        : (held.shapes[slot] ??= tag + held.shapeTail) + fingerprint
      held.shapeMemo = { sample, fingerprint, key }
      return key
    },
  }
}
