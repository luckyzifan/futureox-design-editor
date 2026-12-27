import sketchGradientRanks from '../../../../../design-studio/crates/design-gpu-packet/shaders/sketch-gradient-noise.json'
import { gaussian_box_radii } from '../../generated/design-kernel/design_kernel'
import type { Effect } from '../../model'
import type { BoxRegion, Driver, GpuNode, GpuScene, Rect, Texture } from './types'

export type GpuRendererHost = {
  [key: string]: any
  driver: Driver
  scene: GpuScene
  atlasPages: AtlasPage[]
  acquire(r: Rect, scalar?: boolean, clear?: boolean, site?: any, mode?: number): Surface
  empty(r: Rect): Surface
  copy(src: Surface, r?: Rect): Surface
  retain(src: Surface): Surface
  run(
    mode: number,
    r: Rect,
    inputs?: Surface[],
    configure?: (u: Float32Array) => void,
    channels?: number,
    clip?: Rect,
    scalar?: boolean,
    site?: any,
    unbounded?: boolean,
  ): Surface
  materialField(
    inputs: unknown[],
    r: Rect,
    build: () => any,
    upload?: any,
    dims?: () => [number, number],
    bytes?: number,
    retain?: boolean,
  ): Surface
  filterKernel<T extends Uint8Array | Float32Array>(
    operator: string,
    radius: number,
    build: () => T,
    dims?: (values: T) => [number, number],
  ): Surface
  blur(
    input: Surface,
    sigma: number,
    clampEdges?: boolean,
    alphaOnly?: boolean,
    displayEligible?: boolean,
    admit?: boolean,
    largeExactSourceAllowed?: boolean,
    forceGaussian?: boolean,
    outputRect?: Rect,
  ): Surface | Promise<Surface>
  baseDims(uri: string): [number, number]
  runBoxAxis(current: Surface, output: Rect, axis: 0 | 1, radius: number, kind?: any, smallGaussianSigma?: number): Promise<Surface>
  filterBoxRegion(input: Surface, plan: BoxRegion, kind?: any, smallGaussianSigma?: number): Promise<Surface>
  drawSequentialNodes(ids: readonly string[], target: Surface, plan: any, materials: ReadonlyMap<string, Surface>): Promise<Surface>
}
/** Atlas pages pack grid-sampled images with a zero border per slot: an
 * out-of-bounds neighbour fetch reads zero either way, so packed output is
 * byte-identical to standalone textures. Pages are the eviction unit. */
export const ATLAS_SIDE = 2048
export const ATLAS_MAX_IMAGE = 512
export const ATLAS_PAD = 1
export type AtlasPage = {
  texture: Texture
  x: number
  y: number
  rowHeight: number
  entries: Map<string, string>
}
export type Surface = { texture: Texture; rect: Rect; opaqueInterior?:Rect; normalizedCoverage?: true; logicalBounds?: Rect; compactMaxAbs?: readonly number[]; imageZeroOverIdentity?: true; linearParameterCorners?:true; linearParameterPlane?:true; radialParameterPlane?:true; imageUri?:string }
export const noGeometryWords = new Uint32Array(0)
const spreadBitsF64 = new Float64Array(1)
const spreadBitsU64 = new BigUint64Array(spreadBitsF64.buffer)
export function spreadPathKey(nodeId: string, fx: Pick<Effect, 'kind' | 'spread'>): string {
  spreadBitsF64[0] = fx.spread
  return `${nodeId}:${fx.kind}:${spreadBitsU64[0].toString(16).padStart(16, '0')}`
}
export function sketchPlateReadReach(stops: { strength: number }[] | undefined, sigma: number, backdrop: boolean): number {
  const strongest = stops
    ? stops.reduce((max, s) => Math.max(max, Math.fround(s.strength)), 0)
    : 1
  const max = Math.fround(Math.fround(sigma) * strongest)
  const optScale = backdrop ? Math.fround(Math.SQRT2) : 1
  if (!Number.isFinite(max) || Math.fround(max * optScale) <= 0.75) return 0
  let level = Math.fround(1.5 / optScale)
  while (level < max && level < 512) level = Math.min(512, Math.fround(level * 2))
  if (level < max) level = 512
  const physical = Math.fround(level * optScale)
  const taps = Math.round(4 * physical)
  if (taps <= 192) return taps
  const stages = physical > 512 ? 2 : 1
  const stageSigma = stages === 2 ? Math.fround(physical / Math.fround(Math.SQRT2)) : physical
  const variance = Math.fround((stageSigma * stageSigma) / 4)
  const r = Math.floor((Math.sqrt(12 * variance + 1) - 1) * 0.5)
  const edge = r + 1
  const frac = edge * edge === variance ? 0 : Math.min(1, Math.max(0, ((2 * r + 1) * (variance - (r * edge) / 3)) / (2 * (edge * edge - variance))))
  return 4 * stages * (r + (frac > 0 ? 1 : 0))
}
export function sketchBackdropReach(stops: { strength: number }[] | undefined, sigma: number): number {
  return Math.max(sketchPlateReadReach(stops, sigma, true), sketchPlateReadReach(stops, sigma, false))
}
/** Mirror Effect::sketch_frost_aperture on the compiled backdrop lattice. */
export function sketchFrostAperture(effect: Effect, node: GpuNode): Rect | undefined {
  const box = node.backdropBox
  if (!effect.sketchBackdrop || effect.kind !== 'glass' || !(effect.radius > 0) ||
      !effect.glass || effect.gradientBlur || !node.glassShape || !box ||
      node.matrix[1] !== 0 || node.matrix[2] !== 0 || !box.every(Number.isInteger)) return
  const [x, y, w, h] = box
  if (w > 0 && h > 0) return { x, y, w, h }
}
export function rotatedLocalCaptureRect(
  matrix: readonly number[],
  inverse: readonly number[],
  size: readonly [number, number],
  output: Rect,
  reach: number,
): Rect | null {
  if (!Number.isFinite(reach) || reach < 0) return null
  if (!Number.isFinite(output.x) || !Number.isFinite(output.y) || !Number.isFinite(output.w) || !Number.isFinite(output.h) || output.w <= 0 || output.h <= 0) return null
  const [a, b, c, d] = matrix
  const sx = Math.hypot(a, b)
  const sy = Math.hypot(c, d)
  if (!(Number.isFinite(sx) && Number.isFinite(sy) && sx > 0 && sy > 0)) return null
  const extent = (length: number): number | null => {
    if (!(Number.isFinite(length) && length > 0)) return null
    const integer = Math.round(length)
    const value = integer >= 1 && Math.abs(length - integer) <= 1e-6 * Math.max(Math.abs(length), 1)
      ? integer
      : Math.ceil(length)
    return value >= 1 && value <= 16384 ? value : null
  }
  const fullW = extent(size[0] * sx)
  const fullH = extent(size[1] * sy)
  if (fullW === null || fullH === null) return null
  const [ia, ib, ic, id, itx, ity] = inverse
  const right = output.x + output.w
  const bottom = output.y + output.h
  const corners: [number, number][] = [
    [output.x, output.y],
    [right, output.y],
    [output.x, bottom],
    [right, bottom],
  ]
  let minGx = Infinity, maxGx = -Infinity, minGy = Infinity, maxGy = -Infinity
  for (const [cx, cy] of corners) {
    const px = ia * cx + ic * cy + itx
    const py = ib * cx + id * cy + ity
    const gx = px * sx - 0.5
    const gy = py * sy - 0.5
    if (!(Number.isFinite(gx) && Number.isFinite(gy))) return null
    if (gx < minGx) minGx = gx
    if (gx > maxGx) maxGx = gx
    if (gy < minGy) minGy = gy
    if (gy > maxGy) maxGy = gy
  }
  const pad = Math.max(1, reach + 1)
  const ox0 = Math.min(Math.max(Math.floor(minGx), 0), fullW - 1)
  const ox1 = Math.min(Math.max(Math.floor(maxGx) + 1, 0), fullW - 1)
  const oy0 = Math.min(Math.max(Math.floor(minGy), 0), fullH - 1)
  const oy1 = Math.min(Math.max(Math.floor(maxGy) + 1, 0), fullH - 1)
  const ix0 = Math.max(0, ox0 - pad)
  const ix1 = Math.min(fullW - 1, ox1 + pad)
  const iy0 = Math.max(0, oy0 - pad)
  const iy1 = Math.min(fullH - 1, oy1 + pad)
  return { x: ix0, y: iy0, w: ix1 - ix0 + 1, h: iy1 - iy0 + 1 }
}
export const CONSTANT_RGBA_F32 = new Float32Array(4)
export const CONSTANT_RGBA_U32 = new Uint32Array(CONSTANT_RGBA_F32.buffer)
export const numKey = (value: number) => Object.is(value, -0) ? '-0' : String(value)

function needsCustomExactKey(value: unknown, ancestors: Set<object>): boolean {
  if (typeof value === 'number') return Object.is(value, -0)
  if (value === null || typeof value !== 'object') return false
  if (typeof (value as { toJSON?: unknown }).toJSON === 'function') return true
  if (ancestors.has(value)) return true
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        if (needsCustomExactKey(value[i], ancestors)) return true
      }
      return false
    }
    for (const key of Object.keys(value)) {
      if (needsCustomExactKey((value as Record<string, unknown>)[key], ancestors)) return true
    }
    return false
  } finally {
    ancestors.delete(value)
  }
}

function serializeExactKey(value: unknown, key: string, ancestors: Set<object>): string | undefined {
  let current = value
  if (current !== null && (typeof current === 'object' || typeof current === 'function')) {
    const toJson = (current as { toJSON?: unknown }).toJSON
    if (typeof toJson === 'function') current = toJson.call(current, key)
  }
  if (current !== null && typeof current === 'object') {
    if (current instanceof Number || current instanceof String || current instanceof Boolean) {
      current = current.valueOf()
    }
  }
  if (current === null) return 'null'
  const kind = typeof current
  if (kind === 'number') {
    if (Object.is(current, -0)) return '-0'
    return Number.isFinite(current as number) ? String(current) : 'null'
  }
  if (kind === 'boolean') return current ? 'true' : 'false'
  if (kind === 'string') return JSON.stringify(current)
  if (kind === 'undefined' || kind === 'function' || kind === 'symbol') return undefined
  if (kind === 'bigint') throw new TypeError('Do not know how to serialize a BigInt')
  const obj = current as object
  if (ancestors.has(obj)) throw new TypeError('Converting circular structure to JSON')
  ancestors.add(obj)
  try {
    if (Array.isArray(obj)) {
      const parts = new Array<string>(obj.length)
      for (let i = 0; i < obj.length; i++) {
        parts[i] = serializeExactKey(obj[i], String(i), ancestors) ?? 'null'
      }
      return `[${parts.join(',')}]`
    }
    const parts: string[] = []
    for (const prop of Object.keys(obj)) {
      const encoded = serializeExactKey((obj as Record<string, unknown>)[prop], prop, ancestors)
      if (encoded !== undefined) parts.push(`${JSON.stringify(prop)}:${encoded}`)
    }
    return `{${parts.join(',')}}`
  } finally {
    ancestors.delete(obj)
  }
}

/** Deterministic cache key preserving exact JSON semantics while encoding
 * numeric `-0` as unquoted `-0` so it never collides with `0` or string `"-0"`. */
export function exactKeyString(value: unknown): string {
  if (!needsCustomExactKey(value, new Set())) return JSON.stringify(value)
  return serializeExactKey(value, '', new Set()) as string
}

export function materialFieldKey(inputs: unknown[]): string {
  return exactKeyString(inputs)
}
export const containsRect = (outer: Rect | undefined, inner: Rect) => !!outer &&
  outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.w >= inner.x + inner.w && outer.y + outer.h >= inner.y + inner.h
export const sameSurface = (a: Surface | undefined, b: Surface | undefined) => a === b || !!a && !!b &&
  a.texture === b.texture && a.rect.x === b.rect.x && a.rect.y === b.rect.y && a.rect.w === b.rect.w && a.rect.h === b.rect.h &&
  (a.logicalBounds === b.logicalBounds || !!a.logicalBounds && !!b.logicalBounds &&
    a.logicalBounds.x === b.logicalBounds.x && a.logicalBounds.y === b.logicalBounds.y &&
    a.logicalBounds.w === b.logicalBounds.w && a.logicalBounds.h === b.logicalBounds.h)
export const rgb = (hex: string) => {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error('无效颜色')
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
}
const cachedRgbTriples = new WeakMap<readonly number[], number[]>()
const parsedRgbCache = new Map<string, number[]>()
/** Hot-path `scene.colors` RGB accessor: reuses the 3-channel array instead of
 * allocating `slice(0, 3)` per paint while still observing in-place palette edits. */
export function sceneRgb(colors: Readonly<Record<string, readonly number[]>> | undefined, s: string): number[] {
  const entry = colors?.[s]
  if (entry) {
    let cached = cachedRgbTriples.get(entry)
    if (!cached || cached.length !== Math.min(3, entry.length) || cached.some((value, i) => !Object.is(value, entry[i]))) {
      cached = entry.slice(0, 3)
      cachedRgbTriples.set(entry, cached)
    }
    return cached
  }
  let parsed = parsedRgbCache.get(s)
  if (!parsed) {
    if (parsedRgbCache.size >= 4096) parsedRgbCache.clear()
    parsed = rgb(s)
    parsedRgbCache.set(s, parsed)
  }
  return parsed
}
export const anyOutOfUnitRange = (rgb: readonly number[], alpha: number, opacity: number) => {
  for (const value of rgb) if (!(value >= 0 && value <= 1)) return true
  return !(alpha >= 0 && alpha <= 1) || !(opacity >= 0 && opacity <= 1)
}
export const finiteUnitRgb = (rgb: readonly number[]) => {
  for (const value of rgb) {
    const rounded = Math.fround(value)
    if (!Number.isFinite(rounded) || rounded < 0 || rounded > 1) return false
  }
  return true
}
export const finiteUnitAlpha = (alpha: number) => {
  const rounded = Math.fround(alpha)
  return Number.isFinite(rounded) && rounded >= 0 && rounded <= 1
}
export const isGradientKind = (kind: string) => kind === 'linear' || kind === 'radial' || kind === 'angular' || kind === 'diamond'
export const isRadialGradientKind = (kind: string) => kind === 'radial' || kind === 'angular' || kind === 'diamond'
export const isSourceFilterFactor = (factor: number) =>
  factor === 2 || factor === 4 || factor === 8 || factor === 16 || factor === 32 || factor === 64 || factor === 128 || factor === 256
export const isAreaSampleHeader = (value: number | undefined) => value === 3 || value === 4
/** Check if an image cache key matches a base URI (handles level/atlas/adjust variants) */
export const isLevelKey = (key: string, baseUri: string): boolean => {
  // key formats: "uri", "uri#level", "uri#level@a", "uri#level~adjust", "uri#level@a~adjust"
  return key===baseUri || key.length>baseUri.length && key.charCodeAt(baseUri.length)===35 && key.startsWith(baseUri)
}
export function gaussianRadii(sigma: number): number[] {
  return Array.from(gaussian_box_radii(sigma))
}
export type ManagedImageLoader = ((uri: string, byte?: boolean, level?: number) => {
  width: number
  height: number
  pixels: Float32Array
  bytes?: Uint8Array
  linearRows?: () => import('../image-row-source').LinearImageRows
  linearWindow?:(x:number,y:number,w:number,h:number)=>Float32Array
  linearRowReason?:1|2
  dispose?: () => void
}) & {
  dimensions?: (uri: string, byte: boolean) => [number, number]
  sampleWindow?: (uri:string,dims:readonly number[],window:Rect)=>Float32Array
  sampleGrid?: (uri:string,dims:readonly number[],xs:readonly number[],ys:readonly number[])=>Float32Array|undefined
  straightSrgb8?: (uri:string)=>{width:number;height:number;bytes:Uint8Array}|undefined
  projectGaussian?: (uri: string, source: Float32Array, output: Rect, parameters: string, project: () => Float32Array) => Float32Array
}
/** Mirror of the kernel's `image_mipmap::mip_levels`: the base plus one level
 * per ceil-halving until both extents reach one texel. Kept inline so the
 * selected level always clamps against the same chain the kernel builds. */
export function mipLevelsFor(dims: [number, number]): number {
  let [w, h] = dims, levels = 1
  if (!Number.isFinite(w) || !Number.isFinite(h)) return 1
  w = Math.floor(w)
  h = Math.floor(h)
  while (w > 1 || h > 1) {
    w = Math.ceil(w / 2)
    h = Math.ceil(h / 2)
    levels++
  }
  return levels
}
export const MATERIAL_FIELD_KINDS = new Map<unknown, number>(['image-axes-support','image-grid','gradient-grid','gradient-lookup',
  'figma-gradient-field','texture','glass','glass-border'].map((kind,index) => [kind,index+1]))
MATERIAL_FIELD_KINDS.set('gradient-phase-grid',MATERIAL_FIELD_KINDS.get('gradient-grid')!)
MATERIAL_FIELD_KINDS.set('gradient-phase-axis',MATERIAL_FIELD_KINDS.get('gradient-grid')!)
MATERIAL_FIELD_KINDS.set('glass-axes',MATERIAL_FIELD_KINDS.get('glass')!)
/** Kernel sampling-field guards (sampling.rs/paint.rs): dense coordinate
 * grids reject over 16,777,216 f32 values (4,194,304 pixels); separable axis
 * proofs reject spans over 2,097,152 entries. Rects past either limit must
 * take the chunked regional path rather than fail the render request. */
export const SAMPLING_DENSE_PIXEL_LIMIT = 4_194_304
export const SAMPLING_AXES_SPAN_LIMIT = 2_097_152
export const samplingFieldOverGuard = (rect: { w: number; h: number }) =>
  !Number.isFinite(rect.w) || !Number.isFinite(rect.h) || rect.w < 0 || rect.h < 0 ||
  rect.w * rect.h > SAMPLING_DENSE_PIXEL_LIMIT || Math.max(rect.w, rect.h) > SAMPLING_AXES_SPAN_LIMIT
export const isSamplingFieldOverGuardError = (error: unknown) => {
  // WASM kernel errors surface as plain strings, not Error instances.
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return message.includes('exceeds 64 MiB')
}
// The Rust/native compositor packs the same immutable ranks into these
// free two-stop uniform slots. Three byte ranks fit in a binary32 integer.
export const sketchGradientRanksPacked = Float32Array.from({ length: 86 }, (_, word) => {
  const i = word * 3
  return sketchGradientRanks[i] + (sketchGradientRanks[i + 1] ?? 0) * 256 + (sketchGradientRanks[i + 2] ?? 0) * 65536
})
