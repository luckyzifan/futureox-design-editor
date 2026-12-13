import { decode_fig_network_json, decode_fig_network_stroke_json, decode_fig_rounded_network_json, decode_fig_fill_commands_json, fig_boolean_outline_key_json, network_geometry_json, fig_mask_suffixes, fig_stroke_caps_json, fig_progressive_background_json, fig_singular_container_json, fig_spatial_json } from './generated/design-kernel/design_kernel'
import { assertImportInputBytes } from './import-input-policy'
import { fig_weight_slots_json } from './generated/design-kernel/design_kernel'
import { figArchive, figArchiveBudget, inflateFigDeflate } from './import-fig-archive'
import { assertFigSourceLayerCount } from './import-fig-limits'
export { figArchive } from './import-fig-archive'
import { preflightFigZstd } from './import-fig-zstd'
import { boundedImportWarnings } from './import-warnings'
import { Decompress } from 'fzstd'
import { ByteBuffer, decodeBinarySchema, type Definition, type Schema } from 'kiwi-schema'
import {
  blank,
  blendModes,
  container,
  node,
  paint,
  stroke,
  effect,
  uid,
  defaultTextStyle,
  defaultLayout,
  defaultSizing,
  hasStrokeMarkers,
  hasLayerExports,
  hasLocalTools,
  hasSchema20Features,
  hasSchema33Features,
  hasSchema37Features,
  hasSchema38Features,
  INDIVIDUAL_STROKE_SCHEMA,
  supportsIndividualStrokes,
  hasExtendedPrototypeTriggers,
  PROTOTYPE_FLOW_SCHEMA,
  PROTOTYPE_FIXED_SCHEMA,
  PROTOTYPE_TRIGGER_SCHEMA,
  hasGradientBlur,
  type Blend,
  type DesignDocument, type DesignNode,
  type Matrix,
  type Paint,
  type StrokeMarker,
  type Network,
  type Stroke,
  type Effect,
  type GridTrack,
  type AnnotationCategory,
  type LocalReview,
} from './model'
import type { ImportedDesign } from './import-svg'
import { emptySystem } from './design-system'
import { applyFigTextLayout, figTextCase, hasFigAutomaticLineHeight, importFigTextExtras, importFigTextLists, importFigTextRuns, type FigInstanceTextLayout } from './import-fig-text'
import { applyFigFacet, assertFigStructure, figNodeKind, figNote, figPreserveRaw, importFigPrototype, parkFigReceipts, type FigReceipts } from './import-fig-nodes'
import { defaultColorSettings } from './color'
import { figImageAdjust, figImageTile } from './import-fig-image'
import { importFigComponents } from './import-fig-components'
import { figArcData, figBlendMode, figExportSettings, figLayoutGrids, figPrototypeOverflow } from './import-fig-properties'
import { applyFigDocumentSemantics, figGuides, importFigVariableNodes, includeFigRecord, storeFigVariables } from './import-fig-document'
import { inverse } from './commands/affine'
import type { RepeatTransform } from './repeat-transforms'

const BYTE_ARRAY_LIMIT = 64 * 1024 * 1024
function collector(limit = BYTE_ARRAY_LIMIT, compressedLength?: number) {
  const chunks: Uint8Array[] = []
  let size = 0
  return {
    push: (x: Uint8Array) => {
      size += x.length
      if (size > limit) throw new Error('导入解压数据超限')
      if (compressedLength !== undefined && size > 4096 && size > compressedLength * 200)
        throw new Error('FIG 分段展开比例超过 200')
      chunks.push(x)
    },
    bytes: () => {
      const out = new Uint8Array(size)
      let at = 0
      for (const c of chunks) {
        out.set(c, at)
        at += c.length
      }
      return out
    },
  }
}
function inflate(bytes: Uint8Array, limit = figArchiveBudget().kiwiData) {
  const c = collector(limit, bytes.length),
    zstd = bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd
  if (bytes[0] >= 0x50 && bytes[0] <= 0x5f && bytes[1] === 0x2a && bytes[2] === 0x4d && bytes[3] === 0x18)
    throw new Error('FIG Zstd 不支持跳过帧')
  const declared = zstd ? preflightFigZstd(bytes, limit) : undefined
  if (declared !== undefined && declared > 4096 && declared > bytes.length * 200)
    throw new Error('FIG 分段声明展开比例超过 200')
  if (zstd) {
    const stream = new Decompress(c.push)
    for (let i = 0; i < bytes.length; i += 1024)
      stream.push(bytes.subarray(i, i + 1024), i + 1024 >= bytes.length)
  } else inflateFigDeflate(bytes, limit, c.push)
  const output = c.bytes()
  if (declared !== undefined && output.length !== declared) throw new Error('Zstd 内容长度不符')
  return output
}
/** One complete value. The ceiling stays 2_000_000; a large file continues in
 * another segment instead of raising this untrusted read budget. */
const FIG_SEGMENT_WORK = 2_000_000
const FIG_MAX_DEPTH = 128
class FigDecodeBudgetError extends Error {
  constructor(readonly reason: 'work' | 'depth') {
    super('FIG 解码预算超限')
  }
}
const workBudget = (error: unknown): error is FigDecodeBudgetError =>
  error instanceof FigDecodeBudgetError && error.reason === 'work'

/** Interpret the embedded schema. Imported names are data, never generated JS.
 * Message fields and message-array elements are segment boundaries. A value
 * that crosses the segment restarts alone; a value that still does not fit
 * rejects. Struct fields stay in one segment. Byte arrays are payload, not
 * one read per byte. The same rules are enforced by the native kiwi reader. */
export function decodeKiwi(schema: Schema, bytes: Uint8Array): Record<string, any> {
  if (schema.definitions.length > 4096) throw new Error('FIG schema 过大')
  const defs = new Map(schema.definitions.map((d) => [d.name, d]))
  if (defs.size !== schema.definitions.length) throw new Error('FIG schema 类型名称重复')
  const messageFields = new Map<Definition, Map<number, Definition['fields'][number]>>()
  const bb = new ByteBuffer(bytes)
  const cursor = bb as unknown as { _index: number }
  if (!Number.isInteger(cursor._index)) throw new Error('FIG 解码游标不可用')
  let work = 0
  const valueAt = (f: Definition['fields'][number], depth: number): any => {
    if (!f.type) throw new Error('FIG 字段缺少类型')
    if (!f.isArray) return read(f.type, depth + 1)
    const count = bb.readVarUint()
    if (count > BYTE_ARRAY_LIMIT || (f.type !== 'byte' && count > 200000)) throw new Error('FIG 数组过大')
    if (f.type === 'byte') {
      const out = new Uint8Array(count)
      for (let i = 0; i < count; i++) out[i] = bb.readByte()
      return out
    }
    const message = defs.get(f.type)?.kind === 'MESSAGE'
    const items = new Array(count)
    for (let i = 0; i < count; i++) {
      if (!message) {
        items[i] = read(f.type, depth + 1)
        continue
      }
      const at = cursor._index
      const spent = work
      try {
        items[i] = read(f.type, depth + 1)
      } catch (error) {
        if (!workBudget(error) || spent === 0) throw error
        cursor._index = at
        work = 0
        items[i] = read(f.type, depth + 1)
      }
    }
    return items
  }
  const read = (type: string, depth: number): any => {
    if (depth > FIG_MAX_DEPTH) throw new FigDecodeBudgetError('depth')
    if (++work > FIG_SEGMENT_WORK) throw new FigDecodeBudgetError('work')
    switch (type) {
      case 'bool':
        return !!bb.readByte()
      case 'byte':
        return bb.readByte()
      case 'int':
        return bb.readVarInt()
      case 'uint':
        return bb.readVarUint()
      case 'float':
        return bb.readVarFloat()
      case 'string':
        return bb.readString()
      case 'uint64':
        return bb.readVarUint64().toString()
      case 'int64':
        return bb.readVarInt64().toString()
    }
    const d = defs.get(type)
    if (!d) throw new Error(`未知 FIG 类型 ${type}`)
    if (d.kind === 'ENUM') {
      const value = bb.readVarUint()
      return d.fields.find((f) => f.value === value)?.name ?? value
    }
    const result: Record<string, any> = Object.create(null)
    const assign = (f: Definition['fields'][number]) => {
      result[f.name] = valueAt(f, depth)
    }
    if (d.kind === 'STRUCT') {
      for (const f of d.fields) assign(f)
      return result
    }
    let byId = messageFields.get(d)
    if (!byId) {
      byId = new Map(d.fields.map((f) => [f.value, f]))
      messageFields.set(d, byId)
    }
    for (;;) {
      const at = cursor._index
      const spent = work
      const tag = bb.readVarUint()
      if (tag === 0) break
      const f = byId.get(tag)
      if (!f) throw new Error(`FIG schema 缺少字段 ${tag}`)
      try {
        assign(f)
      } catch (error) {
        if (!workBudget(error) || spent === 0) throw error
        cursor._index = at
        work = 0
        if (bb.readVarUint() !== tag) throw new Error(`FIG schema 缺少字段 ${tag}`)
        assign(f)
      }
    }
    return result
  }
  return read('Message', 0)
}
export function decodeFig(bytes: Uint8Array) {
  assertImportInputBytes(bytes.length)
  const files = figArchive(bytes),
    canvas = files['canvas.fig']
  if (new TextDecoder().decode(canvas.subarray(0, 8)) !== 'fig-kiwi' || canvas.length < 20)
    throw new Error('不支持的 FIG 文件头')
  const view = new DataView(canvas.buffer, canvas.byteOffset, canvas.byteLength)
  let offset = 12
  const parts: Uint8Array[] = []
  for (let i = 0; i < 2; i++) {
    if (offset + 4 > canvas.length) throw new Error('FIG 分段长度缺失')
    const length = view.getUint32(offset, true)
    offset += 4
    if (!length || offset + length > canvas.length) throw new Error('FIG 分段长度无效')
    parts.push(canvas.subarray(offset, offset + length))
    offset += length
  }
  if (offset !== canvas.length) throw new Error('FIG 分段存在尾随数据')
  const schema = inflate(parts[0], 4 * 1024 * 1024)
  const data = inflate(parts[1], figArchiveBudget().kiwiData)
  return { data: decodeKiwi(decodeBinarySchema(schema), data), files }
}
const guid = (g: any) => (typeof g === 'string' ? g : g ? `${g.sessionID}:${g.localID}` : '')
type FigColorSpace = 'srgb' | 'display-p3'
function pageBackground(record: any, space: FigColorSpace) {
  if (record.backgroundEnabled !== undefined && typeof record.backgroundEnabled !== 'boolean')
    throw new Error('FIG 页面背景开关无效')
  const opacity = record.backgroundOpacity
  if (opacity !== undefined && (typeof opacity !== 'number' || !Number.isFinite(opacity) || opacity < 0 || opacity > 1))
    throw new Error('FIG 页面背景透明度无效')
  const color = record.backgroundColor
  const alpha = color?.a
  if (alpha !== undefined && (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha < 0 || alpha > 1))
    throw new Error('FIG 页面背景颜色透明度无效')
  const enabled = record.backgroundEnabled !== false
  const factor = enabled ? (alpha ?? 1) * (opacity ?? 1) : 0
  const source = color ?? { r: 1, g: 1, b: 1 }
  if (factor === 1) return rgb(source, space)
  const values = ['r', 'g', 'b'].map(key => source?.[key] ?? (color ? 0 : 1))
  if (values.some(value => typeof value !== 'number' || !Number.isFinite(value)))
    throw new Error('FIG 页面背景颜色无效')
  return `color(${space} ${values.join(' ')} / ${factor})`
}
const rgb = (c: any, space: FigColorSpace) => {
  const values = ['r','g','b'].map(k=>c?.[k] ?? 0)
  if(values.some(v=>typeof v!=='number'||!Number.isFinite(v)))throw new Error('FIG 颜色数值无效')
  if(space==='srgb' && values.every(v=>v>=0&&v<=1&&Math.round(v*255)/255===v))
    return '#'+values.map(v=>Math.round(v*255).toString(16).padStart(2,'0')).join('')
  return `color(${space} ${values.join(' ')} / 1)`
}
// Figma keeps alpha on each stop's Color, independently of paint opacity.
// Use the same portable straight-RGBA representation as the Sketch codec.
const gradientStopColor = (c: any, space: FigColorSpace) => {
  const alpha = c?.a ?? 1
  if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1)
    throw new Error('FIG 渐变色标透明度无效')
  if (alpha === 1) return rgb(c, space)
  const components = ['r', 'g', 'b'].map(k => c?.[k] ?? 0)
  if (components.some(v => !Number.isFinite(v) || v < 0 || v > 1))
    throw new Error('FIG 渐变色标颜色无效')
  return `color(${space} ${components.join(' ')} / ${alpha})`
}
const matrix = (m: any): Matrix =>
  m ? [m.m00, m.m10, m.m01, m.m11, m.m02, m.m12] : [1, 0, 0, 1, 0, 0]
// A present FIG matrix omits nothing the native reader treats as zero.
// Absent matrices stay identity. The 1e-9 cutoff matches singular.rs.
const figMatrix = (m: any): Matrix => {
  if (!m) return [1, 0, 0, 1, 0, 0]
  return [m.m00, m.m10, m.m01, m.m11, m.m02, m.m12].map(value =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0) as Matrix
}
const mayBeSingular = (transform: Matrix) =>
  transform.length === 6 && transform.every(value => Number.isFinite(value) && Math.abs(value) <= 1e7) &&
  Math.abs(transform[0] * transform[3] - transform[1] * transform[2]) < 1e-9
const bytesData = (bytes: Uint8Array) => {
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64
  if (typeof native === 'function') return native.call(bytes)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32768)
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768))
  return btoa(binary)
}
type ReadGeometry = (key: string, decode: () => string) => string

// A FIG blob index is file-local. Cache only short native results for this
// import and parse them per layer to keep edits to one copy independent.
function figGeometryReader(): ReadGeometry {
  const recent = new Map<string, string>()
  return (key, decode) => {
    const cached = recent.get(key)
    if (cached !== undefined) return cached
    const value = decode()
    if (key.length + value.length <= 8192) {
      if (recent.size === 512) recent.delete(recent.keys().next().value!)
      recent.set(key, value)
    }
    return value
  }
}

function vectorBlob(bytes: Uint8Array, sx: number, sy: number, warnings: {add(message:string):unknown},record:any, readGeometry: ReadGeometry): Pick<DesignNode,'network'|'vectorGeometry'> & { strokeCap?: string; strokeJoin?: string } {
  const rounded=record.cornerRadius>0||record.vectorData?.styleOverrideTable!==undefined
  const encoded = rounded
    ? decode_fig_rounded_network_json(bytes, sx, sy, record.cornerRadius ?? 0, record.cornerSmoothing ?? 0, JSON.stringify(record.vectorData?.styleOverrideTable ?? null))
    : readGeometry(`network/${record.vectorData.vectorNetworkBlob}/${sx}/${sy}`, () => decode_fig_network_json(bytes, sx, sy))
  const decoded=JSON.parse(encoded) as Pick<DesignNode,'network'|'vectorGeometry'>&{vertexStyles:number[];regionStyles:number[];cornersApplied?:boolean;strokeCap?:string;strokeJoin?:string}
  if(rounded&&!decoded.cornersApplied)warnings.add('FIG 矢量圆角包含尚不支持的轮廓、平滑或样式覆盖；源样式需要核对')
  if(decoded.vertexStyles.some(id=>id!==0)||decoded.regionStyles.some(id=>id!==0))warnings.add('FIG 矢量包含独立顶点或区域样式；几何与区域引用已保留，样式覆盖需要核对')
  return {
    ...(decoded.network?{network:decoded.network}:{}),
    ...(decoded.vectorGeometry?{vectorGeometry:decoded.vectorGeometry}:{}),
    ...(decoded.strokeCap?{strokeCap:decoded.strokeCap as string}:{}),
    ...(decoded.strokeJoin?{strokeJoin:decoded.strokeJoin as string}:{}),
  }
}

/** The field names and enum values here come from the embedded native FIG schema,
 * not the REST/plugin API. Keep unsupported layout semantics explicit: silently
 * treating GRID, baseline alignment or weighted growth as a vertical stack loses
 * both the imported appearance and subsequent editing behavior. */
type FigLayoutRecord = Record<string, unknown> & {
  stackMode?: string
  stackChildPrimaryGrow?: number
  size?: { x: number; y: number }
  minSize?: { value?: { x: number; y: number } }
  maxSize?: { value?: { x: number; y: number } }
}
type ParsedFigGridTracks = {
  columns: number
  fillRows: boolean
  hasFlexRow: boolean
  gridColumns?: GridTrack[]
  gridRows?: GridTrack[]
  colIds: string[]
  rowIds: string[]
}

function guidKeyOf(id: unknown): string | undefined {
  if (!id || typeof id !== 'object') return undefined
  const g = id as { sessionID?: unknown; localID?: unknown }
  if (typeof g.sessionID !== 'number' || typeof g.localID !== 'number') return undefined
  return `${g.sessionID}:${g.localID}`
}

const parsedGridTracksCache = new WeakMap<FigLayoutRecord, ParsedFigGridTracks | 'unsupported' | 'invalid'>()

function cachedFigGridTracks(r: FigLayoutRecord): ParsedFigGridTracks | 'unsupported' | 'invalid' {
  const cached = parsedGridTracksCache.get(r)
  if (cached !== undefined) return cached
  const parsed = parseFigGridTracks(r)
  parsedGridTracksCache.set(r, parsed)
  return parsed
}

function parseFigGridTracks(r: FigLayoutRecord): ParsedFigGridTracks | 'unsupported' | 'invalid' {
  const colEntries = (r.gridColumns as { entries?: any[] } | undefined)?.entries
  const rowEntries = (r.gridRows as { entries?: any[] } | undefined)?.entries
  const colSizing = (r.gridColumnsSizing as { entries?: any[] } | undefined)?.entries
  const rowSizing = (r.gridRowsSizing as { entries?: any[] } | undefined)?.entries
  if (
    !Array.isArray(colEntries) || colEntries.length < 1 || colEntries.length > 64 ||
    !Array.isArray(rowEntries) || rowEntries.length < 1 || rowEntries.length > 64 ||
    !Array.isArray(colSizing) || colSizing.length !== colEntries.length ||
    !Array.isArray(rowSizing) || rowSizing.length !== rowEntries.length
  ) {
    return 'invalid'
  }
  const validBound = (bound: any) => {
    if (!bound || typeof bound !== 'object') return false
    if (bound.type === 'HUG') return true
    if (bound.type === 'FLEX') return typeof bound.value === 'number' && Number.isFinite(bound.value) && bound.value >= 0.01 && bound.value <= 1e5
    if (bound.type === 'FIXED') return typeof bound.value === 'number' && Number.isFinite(bound.value) && bound.value >= 0 && bound.value <= 1e5
    return false
  }
  const validTracks = (entries: any[]) =>
    entries.every(entry => validBound(entry?.trackSize?.minSizing) && validBound(entry?.trackSize?.maxSizing))
  if (!validTracks(colSizing) || !validTracks(rowSizing)) return 'invalid'

  const decodeAxis = (entries: any[], sizing: any[]): { tracks: GridTrack[]; ids: string[] } | null => {
    const ordered = entries
      .map((entry, idx) => ({ entry, idx, pos: typeof entry?.position === 'string' ? entry.position : '' }))
      .sort((a, b) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : a.idx - b.idx))
    const tracks: GridTrack[] = []
    const ids: string[] = []
    for (let i = 0; i < ordered.length; i++) {
      const gid = guidKeyOf(ordered[i].entry?.id)
      ids.push(gid ?? `__idx_${i}`)
      const szEntry = (gid ? sizing.find(s => guidKeyOf(s?.id) === gid) : undefined) ?? sizing[i]
      const minS = szEntry?.trackSize?.minSizing
      const maxS = szEntry?.trackSize?.maxSizing
      if (!minS || !maxS) return null
      const minV = typeof minS.value === 'number' ? minS.value : 0
      const maxV = typeof maxS.value === 'number' ? maxS.value : 0
      if (minS.type === 'HUG' && maxS.type === 'HUG') {
        tracks.push({ mode: 'hug' })
      } else if (minS.type === 'FIXED' && maxS.type === 'FIXED' && Math.abs(minV - maxV) <= 1e-4) {
        tracks.push({ mode: 'fixed', value: maxV })
      } else if (
        (minS.type === 'FLEX' && maxS.type === 'FLEX' && Math.abs(minV - maxV) <= 1e-4) ||
        (minS.type === 'HUG' && maxS.type === 'FLEX') ||
        (minS.type === 'FIXED' && minV === 0 && maxS.type === 'FLEX')
      ) {
        tracks.push({ mode: 'flex', value: maxV })
      } else {
        return null
      }
    }
    return { tracks, ids }
  }
  const cols = decodeAxis(colEntries, colSizing)
  const rows = decodeAxis(rowEntries, rowSizing)
  if (!cols || !rows) return 'unsupported'

  const isUniformFlex = (tracks: GridTrack[]) =>
    tracks[0]?.mode === 'flex' && tracks.every(t => t.mode === 'flex' && Math.abs(t.value - (tracks[0] as { value: number }).value) <= 1e-6)
  const colsUniform = isUniformFlex(cols.tracks)
  const rowsUniformFlex = isUniformFlex(rows.tracks)
  const rowsUniformHug = rows.tracks.every(t => t.mode === 'hug')
  const hasFlexRow = rows.tracks.some(t => t.mode === 'flex')

  return {
    columns: cols.tracks.length,
    fillRows: rowsUniformFlex,
    hasFlexRow,
    ...(colsUniform ? {} : { gridColumns: cols.tracks }),
    ...(rowsUniformFlex || rowsUniformHug ? {} : { gridRows: rows.tracks }),
    colIds: cols.ids,
    rowIds: rows.ids,
  }
}

function figSingleChainLength(network: Network): number | undefined {
  const { vertices, edges } = network
  if (vertices.length < 2 || vertices.length > 10000 || edges.length < 1 || edges.length > 10000) return undefined
  const vMap = new Map(vertices.map(v => [v.id, v]))
  const adj = new Map<string, number[]>()
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]
    if (!vMap.has(e.from) || !vMap.has(e.to)) return undefined
    const a = adj.get(e.from) ?? []
    a.push(i)
    if (a.length > 2) return undefined
    adj.set(e.from, a)
    const b = adj.get(e.to) ?? []
    b.push(i)
    if (b.length > 2) return undefined
    adj.set(e.to, b)
  }
  const start = [...adj.entries()].find(([, list]) => list.length === 1)?.[0] ?? edges[0].from
  const visitedEdges = new Set<number>()
  let current = start
  let total = 0
  while (visitedEdges.size < edges.length) {
    const nextEdge = (adj.get(current) ?? []).find(idx => !visitedEdges.has(idx))
    if (nextEdge === undefined) return undefined
    visitedEdges.add(nextEdge)
    const e = edges[nextEdge]
    const forward = e.from === current
    const p0 = vMap.get(forward ? e.from : e.to)!
    const p3 = vMap.get(forward ? e.to : e.from)!
    const c1 = forward ? e.c1 : e.c2
    const c2 = forward ? e.c2 : e.c1
    if (c1 || c2) {
      const c1x = c1?.x ?? p0.x, c1y = c1?.y ?? p0.y
      const c2x = c2?.x ?? p3.x, c2y = c2?.y ?? p3.y
      let px = p0.x, py = p0.y
      for (let step = 1; step <= 8; step++) {
        const t = step / 8, mt = 1 - t
        const nx = mt * mt * mt * p0.x + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t * t * t * p3.x
        const ny = mt * mt * mt * p0.y + 3 * mt * mt * t * c1y + 3 * mt * t * t * c2y + t * t * t * p3.y
        total += Math.hypot(nx - px, ny - py)
        px = nx; py = ny
      }
    } else {
      total += Math.hypot(p3.x - p0.x, p3.y - p0.y)
    }
    current = forward ? e.to : e.from
  }
  return Number.isFinite(total) && total >= 1e-6 ? total : undefined
}

function figRepeatFromModifier(mod: any, boxWidth: number, boxHeight: number, childWidth: number, childHeight: number): RepeatTransform | undefined {
  if (!mod || mod.type !== 'REPEAT' || mod.visible === false) return undefined
  const count = typeof mod.count === 'number' && Number.isInteger(mod.count) && mod.count >= 2 && mod.count <= 256 ? mod.count : undefined
  if (!count) return undefined
  const reverse = mod.order === 'REVERSE' ? -1 : 1
  if (mod.repeatType === 'RADIAL') {
    const angle = (Math.PI * 2 / count) * reverse
    const cx = Number.isFinite(boxWidth) ? boxWidth / 2 : 0
    const cy = Number.isFinite(boxHeight) ? boxHeight / 2 : 0
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || Math.abs(cx) > 1e7 || Math.abs(cy) > 1e7) return undefined
    return { count, translation: { x: 0, y: 0 }, pivot: { x: cx, y: cy }, rotation: angle, scale: { x: 1, y: 1 } }
  }
  if (mod.repeatType === 'LINEAR') {
    const rawX = typeof mod.offset === 'number' ? (mod.axis === 'Y' ? 0 : mod.offset) : (typeof mod.offset?.x === 'number' ? mod.offset.x : 0)
    const rawY = typeof mod.offset === 'number' ? (mod.axis === 'Y' ? mod.offset : 0) : (typeof mod.offset?.y === 'number' ? mod.offset.y : 0)
    const relative = mod.unitType === 'RELATIVE'
    const dx = (relative ? rawX * Math.max(0.01, childWidth) : rawX) * reverse
    const dy = (relative ? rawY * Math.max(0.01, childHeight) : rawY) * reverse
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) > 1e7 || Math.abs(dy) > 1e7) return undefined
    return { count, translation: { x: dx, y: dy }, pivot: { x: 0, y: 0 }, rotation: 0, scale: { x: 1, y: 1 } }
  }
  return undefined
}

function importLayout(n: DesignNode, r: FigLayoutRecord, parent: FigLayoutRecord | undefined, reverseZ: Set<string>, note?: (message: string) => void) {
  const unsupported = (field: string, value: unknown): never => {
    throw new Error(
      `FIG 图层「${n.name}」的 ${field}=${String(value)} 暂不支持无损导入；原文件未修改`,
    )
  }
  const choice = <T>(field: string, values: Record<string, T>, fallback: T): T => {
    const value = r[field]
    if (value === undefined) return fallback
    if (typeof value !== 'string') return unsupported(field, value)
    return Object.hasOwn(values, value) ? values[value] : unsupported(field, value)
  }
  const distance = (field: string, fallback = 0) => {
    const value = r[field] ?? fallback
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e5)
      unsupported(field, value)
    return value as number
  }
  const mode = choice(
    'stackMode',
    { NONE: 'none', HORIZONTAL: 'horizontal', VERTICAL: 'vertical', GRID: 'grid' } as const,
    'none',
  )
  let hasLayout = mode !== 'none'
  const align = { MIN: 'start', CENTER: 'center', MAX: 'end' } as const
  const stackAlign = { MIN: 'start', CENTER: 'unsafe-center', MAX: 'unsafe-end' } as const
  // Older layout generations have different sizing/alignment contracts. Do not
  // apply a modern interpretation to a non-default legacy value.
  let gridFixedHeight = false
  if (hasLayout) {
    for (const [field, neutral] of Object.entries({
      stackPadding: 0,
      stackCounterAlign: 'MIN',
      stackJustify: 'MIN',
      stackAlign: 'MIN',
      stackWidth: 'FIXED',
      stackHeight: 'FIXED',
    })) {
      if (r[field] !== undefined && r[field] !== neutral) unsupported(field, r[field])
    }
    if (
      r.stackCounterAlignContent !== undefined &&
      r.stackCounterAlignContent !== 'AUTO' &&
      !(mode !== 'grid' && r.stackWrap === 'WRAP' && r.stackCounterAlignContent === 'SPACE_BETWEEN')
    ) {
      unsupported('stackCounterAlignContent', r.stackCounterAlignContent)
    }
    if (!['frame', 'group', 'section'].includes(n.kind)) unsupported('stackMode', r.stackMode)
    const horizontal = distance('stackHorizontalPadding'),
      vertical = distance('stackVerticalPadding'),
      // Negative spacing is authored overlap. Padding stays non-negative.
      spacing = (field: string) => {
        const value = r[field] ?? 0
        if (typeof value !== 'number' || !Number.isFinite(value) || value < -1e5 || value > 1e5)
          unsupported(field, value)
        return value as number
      }
    const padding: [number, number, number, number] = [
      vertical,
      distance('stackPaddingRight', horizontal),
      distance('stackPaddingBottom', vertical),
      horizontal,
    ]
    if (r.stackReverseZIndex !== undefined && r.stackReverseZIndex !== false && r.stackReverseZIndex !== true) {
      unsupported('stackReverseZIndex', r.stackReverseZIndex)
    }
    if (mode === 'grid') {
      const gap = spacing('gridColumnGap')
      const lineGap = spacing('gridRowGap')
      const gridTracks = cachedFigGridTracks(r)
      if (gridTracks === 'invalid') return unsupported('stackMode', 'GRID')
      if (gridTracks === 'unsupported') {
        hasLayout = false
        note?.('stackMode=GRID(non-uniform tracks retained with authored child geometry)')
      } else {
        gridFixedHeight = gridTracks.hasFlexRow || (!!gridTracks.gridRows?.length && gridTracks.gridRows.every(t => t.mode === 'fixed'))
        n.layout = {
          ...defaultLayout(),
          mode: 'grid',
          gap,
          lineGap,
          padding,
          columns: gridTracks.columns,
          fillRows: gridTracks.fillRows,
          ...(gridTracks.gridColumns ? { gridColumns: gridTracks.gridColumns } : {}),
          ...(gridTracks.gridRows ? { gridRows: gridTracks.gridRows } : {}),
        }
      }
    } else {
      const wrap = choice('stackWrap', { NO_WRAP: false, WRAP: true }, false)
      n.layout = {
        ...defaultLayout(),
        mode,
        gap: spacing('stackSpacing'),
        lineGap: Number.isNaN(r.stackCounterSpacing) ? spacing('stackSpacing') : spacing('stackCounterSpacing'),
        padding,
        wrap,
        ...(wrap && r.stackCounterAlignContent === 'SPACE_BETWEEN' ? { alignContent: 'space-between' as const } : {}),
        justify: choice(
          'stackPrimaryAlignItems',
          { ...stackAlign, SPACE_BETWEEN: 'space-between', SPACE_EVENLY: 'space-evenly', SPACE_AROUND: 'space-around' } as const,
          'start',
        ),
        align: r.stackCounterAlignItems === 'BASELINE'
          ? (mode === 'horizontal' ? 'baseline' : (note?.('stackCounterAlignItems=BASELINE'), 'start'))
          : choice('stackCounterAlignItems', stackAlign, 'start'),
      }
    }
    if (r.bordersTakeSpace !== undefined) {
      if (typeof r.bordersTakeSpace !== 'boolean') unsupported('bordersTakeSpace', r.bordersTakeSpace)
      if (r.bordersTakeSpace && n.layout) n.layout.bordersAffectLayout = true
    }
    if (hasLayout && r.stackReverseZIndex === true) {
      reverseZ.add(n.id)
      n.layout!.stackingOrder = 'first-on-top'
    }
  }
  const sizing = defaultSizing()
  let hasSizing = hasLayout
  if (n.kind === 'text' && (r.textAutoResize === 'WIDTH_AND_HEIGHT' || r.textAutoResize === 'HEIGHT')) {
    sizing.width = r.textAutoResize === 'WIDTH_AND_HEIGHT' ? 'hug' : 'fixed'
    sizing.height = 'hug'
    hasSizing = true
  }
  if (hasLayout) {
    if (mode === 'grid') {
      sizing.width = 'fixed'
      sizing.height = gridFixedHeight ? 'fixed' : 'hug'
    } else {
      // Native calibration frames 44:3, 52:3, 62:2, 62:191 and 79:2 omit
      // primary sizing and use WITH_IMPLICIT_SIZE on the counter axis. The same
      // Figma nodes report AUTO/AUTO (HUG/HUG) through the Plugin API.
      const sizes = {
          FIXED: 'fixed',
          RESIZE_TO_FIT: 'hug',
          RESIZE_TO_FIT_WITH_IMPLICIT_SIZE: 'hug',
        } as const,
        primary = choice('stackPrimarySizing', sizes, 'hug'),
        counter = choice('stackCounterSizing', sizes, 'fixed')
      sizing.width = mode === 'horizontal' ? primary : counter
      sizing.height = mode === 'horizontal' ? counter : primary
    }
  }
  const parentMode = parent?.stackMode,
    parentHasLayout = parentMode === 'HORIZONTAL' || parentMode === 'VERTICAL',
    parentGridParsed = parentMode === 'GRID' && parent ? cachedFigGridTracks(parent) : undefined,
    parentGrid = typeof parentGridParsed === 'object' ? parentGridParsed : undefined,
    parentIsGrid = !!parentGrid
  if ((parentHasLayout || parentIsGrid) && r.stackPositioning !== undefined) {
    sizing.absolute = choice('stackPositioning', { AUTO: false, ABSOLUTE: true }, false)
    hasSizing = true
  }
  // FIG retains stack fields when auto-layout is disabled or a child becomes
  // absolute. These dormant values must not impose active fill/alignment rules.
  if (parentHasLayout && !sizing.absolute) {
    for (const field of [
      'stackChildMarginTop',
      'stackChildMarginRight',
      'stackChildMarginBottom',
      'stackChildMarginLeft',
    ])
      if (r[field] !== undefined && r[field] !== 0) unsupported(field, r[field])
    const grow = r.stackChildPrimaryGrow ?? 0,
      self = choice(
        'stackChildAlignSelf',
        { ...align, STRETCH: 'stretch', AUTO: null } as const,
        null,
      )
    if (grow !== 0 && grow !== 1) unsupported('stackChildPrimaryGrow', grow)
    if (grow || self !== null) {
      if (grow) sizing[parentMode === 'HORIZONTAL' ? 'width' : 'height'] = 'fill'
      if (self === 'stretch') sizing[parentMode === 'HORIZONTAL' ? 'height' : 'width'] = 'fill'
      sizing.alignSelf = self
      hasSizing = true
    }
  }
  if (parentIsGrid && !sizing.absolute) {
    const span = (field: string): number => {
      const value = r[field] ?? 1
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 64)
        return unsupported(field, value)
      return value
    }
    const colSpan = span('gridColumnSpan')
    const rowSpan = span('gridRowSpan')
    if (colSpan !== 1) { sizing.columnSpan = colSpan; hasSizing = true }
    if (rowSpan !== 1) { sizing.rowSpan = rowSpan; hasSizing = true }
    const colGid = guidKeyOf(r.gridColumnAnchor)
    const colAnchorIdx = colGid
      ? parentGrid!.colIds.indexOf(colGid)
      : typeof r.gridColumnAnchorIndex === 'number' && Number.isInteger(r.gridColumnAnchorIndex)
        ? r.gridColumnAnchorIndex
        : -1
    if (colAnchorIdx >= 0 && colAnchorIdx < 64) {
      sizing.columnStart = colAnchorIdx + 1
      hasSizing = true
    }
    const rowGid = guidKeyOf(r.gridRowAnchor)
    const rowAnchorIdx = rowGid
      ? parentGrid!.rowIds.indexOf(rowGid)
      : typeof r.gridRowAnchorIndex === 'number' && Number.isInteger(r.gridRowAnchorIndex)
        ? r.gridRowAnchorIndex
        : -1
    if (rowAnchorIdx >= 0 && rowAnchorIdx < 256) {
      sizing.rowStart = rowAnchorIdx + 1
      hasSizing = true
    }
    const gridAlign = { ...align, STRETCH: 'stretch', AUTO: 'start' } as const
    const hAlign = choice('gridChildHorizontalAlign', gridAlign, 'start')
    const vAlign = choice('gridChildVerticalAlign', gridAlign, 'start')
    if (hAlign === 'stretch') { sizing.width = 'fill'; hasSizing = true }
    if (vAlign === 'stretch') { sizing.height = 'fill'; hasSizing = true }
    const nonStretchH = hAlign === 'stretch' ? null : hAlign
    const nonStretchV = vAlign === 'stretch' ? null : vAlign
    if (nonStretchH && nonStretchV && nonStretchH !== nonStretchV) {
      // The authored model has one cross-axis alignment. Retain the
      // horizontal value rather than rejecting an otherwise valid grid; the
      // note makes the lossy axis explicit.
      note?.(`gridChildHorizontalAlign=${String(r.gridChildHorizontalAlign)},gridChildVerticalAlign=${String(r.gridChildVerticalAlign)}`)
    }
    const cellAlign = nonStretchH ?? nonStretchV
    if (cellAlign && cellAlign !== 'start') {
      sizing.alignSelf = cellAlign
      hasSizing = true
    }
  }
  for (const [field, prefix] of [
    ['minSize', 'min'],
    ['maxSize', 'max'],
  ] as const) {
    if (r[field]?.value === undefined) continue // OptionalVector with no value means no bound.
    const { x, y } = r[field].value
    // Figma stores an absent maximum as +Infinity (also serialized as the
    // string sentinel). Binary32 may decode the editable 0.01 minimum as
    // 0.009999999776482582, so accept the round-off band and normalize it
    // back to the model floor. A bare `0` is an authored unconstrained axis
    // in native FIG and also normalizes to 0.01.
    const axis = (value: unknown): number | undefined => {
      if (value === undefined) return undefined
      if (prefix === 'max' && (value === Infinity || value === '+Infinity' || value === 'Infinity')) return 1e7
      if (typeof value !== 'number') return unsupported(field, `${String(x)},${String(y)}`)
      if (!Number.isFinite(value)) return unsupported(field, `${String(x)},${String(y)}`)
      if (prefix === 'min' && value >= 0 && value <= 0.01 + 1e-6) return 0.01
      if (value < 0.01 || value > 1e7) unsupported(field, `${String(x)},${String(y)}`)
      return value
    }
    const minX = axis(x), minY = axis(y)
    if (minX !== undefined) sizing[`${prefix}Width`] = minX
    if (minY !== undefined) sizing[`${prefix}Height`] = minY
    const isMaxInfinity = (value: unknown) => value === Infinity || value === '+Infinity' || value === 'Infinity'
    if (prefix === 'max' && (isMaxInfinity(x) || isMaxInfinity(y)))
      note?.(`maxSize=${isMaxInfinity(x) ? '+Infinity' : String(x)},${isMaxInfinity(y) ? '+Infinity' : String(y)}`)
    if (prefix === 'min' && (x === 0 || y === 0)) note?.(`minSize=${String(x)},${String(y)}`)
    hasSizing = true
  }
  if (sizing.minWidth > sizing.maxWidth || sizing.minHeight > sizing.maxHeight)
    unsupported('minSize/maxSize', 'inverted bounds')
  if (hasSizing) n.sizing = sizing
  if (r.horizontalConstraint !== undefined || r.verticalConstraint !== undefined) {
    const anchors = { ...align, STRETCH: 'stretch', SCALE: 'scale' } as const,
      reference = parent?.size
    // A binary32 0.01 decodes just below the editable 0.01 floor. Layer
    // geometry is clamped to that same floor, so reference the normalized
    // parent box rather than the raw float32 value. Otherwise this importer's
    // own export cannot pass validateDocument on the next open.
    const referenceAxis = (value: number | undefined) =>
      typeof value === 'number' && Number.isFinite(value) && value > 0
        ? Math.min(1e7, Math.max(0.01, value))
        : undefined
    const referenceWidth = referenceAxis(reference?.x), referenceHeight = referenceAxis(reference?.y)
    n.constraints = {
      horizontal: choice('horizontalConstraint', anchors, 'start'),
      vertical: choice('verticalConstraint', anchors, 'start'),
      ...(referenceWidth !== undefined ? { referenceWidth } : {}),
      ...(referenceHeight !== undefined ? { referenceHeight } : {}),
    }
  }
}
function figStrokeAlign(align: unknown): Stroke['align'] {
  switch (align ?? 'CENTER') {
    case 'INSIDE': return 'inside'
    case 'OUTSIDE': return 'outside'
    case 'CENTER': return 'center'
    default: throw new Error(`FIG 描边对齐 ${String(align)} 暂不支持；原文件未修改`)
  }
}
function figMiterLimit(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 1000) return value
  return undefined
}
function figStrokeJoin(join: unknown): Stroke['join'] {
  switch (join ?? 'MITER') {
    case 'ROUND': return 'round'
    case 'BEVEL': return 'bevel'
    case 'MITER': return 'miter'
    default: throw new Error(`FIG 描边连接 ${String(join)} 暂不支持；原文件未修改`)
  }
}
/** Kiwi StrokeCap. NONE is the native butt cap. Decorative caps become end markers. */
function figStrokeCap(cap: unknown, warnings: { add(message: string): unknown }): { cap: Stroke['cap']; endMarker?: Stroke['endMarker'] } {
  switch (cap ?? 'NONE') {
    case 'NONE':
    case 'BUTT':
      return { cap: 'butt' }
    case 'ROUND':
      return { cap: 'round' }
    case 'SQUARE':
      return { cap: 'square' }
    case 'ARROW_LINES':
    case 'ARROW_EQUILATERAL':
      return { cap: 'butt', endMarker: 'arrow' }
    case 'TRIANGLE_FILLED':
      return { cap: 'butt', endMarker: 'triangle' }
    case 'DIAMOND_FILLED':
      return { cap: 'butt', endMarker: 'diamond' }
    case 'CIRCLE_FILLED':
      return { cap: 'butt', endMarker: 'circle' }
    default:
      warnings.add(`FIG strokeCap=${String(cap)} 尚不能无损表达，已按平头保留`)
      return { cap: 'butt' }
  }
}
function figRegionRule(entry: any) {
  return entry.windingRule === 'ODD' || entry.windingRule === 'EVENODD' ? 'evenodd' : 'nonzero'
}

function figBakedGeometry(entries: any[], readCommands: (index: number) => string): NonNullable<DesignNode['vectorGeometry']> {
  const fillRule = figRegionRule(entries[0])
  const fill: NonNullable<DesignNode['vectorGeometry']>['fill'] = []
  for (const entry of entries) {
    if (figRegionRule(entry) !== fillRule) throw new Error('FIG 混合区域填充规则需要独立几何工作集')
    const commands: typeof fill = JSON.parse(readCommands(entry.commandsBlob))
    if (fill.length + commands.length > 131072) throw new Error('FIG 矢量路径超出命令预算')
    for (const command of commands) fill.push(command)
  }
  return { fillRule, fill }
}

function figMixedVectorRegions(
  record: any, layer: DesignNode, getBlob: (index: number) => Uint8Array, readCommands: (index: number) => string,
  toPaint: (source: any, note?: (message: string) => void) => Paint | undefined,
): DesignNode[] | undefined {
  const entries = record.fillGeometry
  if (record.type !== 'VECTOR' || !Array.isArray(entries) ||
      !entries.some(entry => figRegionRule(entry) === 'evenodd') ||
      !entries.some(entry => entry.windingRule === 'NONZERO')) return
  if (layer.mask || record.strokeBrushGuid)
    throw new Error('FIG 混合填充区域需要普通矢量图层')
  const source = record.vectorData
  if (!Number.isInteger(source?.vectorNetworkBlob))
    throw new Error('FIG 混合填充区域缺少矢量原始网络')
  const scale = (size: number, normalized: number) => {
    const ratio = size / normalized
    return Number.isFinite(ratio) && ratio > 0 ? ratio : 1
  }
  const decoded = JSON.parse(decode_fig_network_stroke_json(
    getBlob(source.vectorNetworkBlob),
    scale(layer.width, source.normalizedSize?.x),
    scale(layer.height, source.normalizedSize?.y),
  )) as { vectorGeometry?: DesignNode['vectorGeometry']; regionStyles: number[]; regionWindings: string[] }
  if (!decoded.vectorGeometry || decoded.regionStyles.length !== entries.length)
    throw new Error('FIG 混合填充未覆盖所有原始区域')
  let commands = 0
  const children = entries.map((entry, index) => {
    const style = entry.styleID ?? 0
    const geometry = figBakedGeometry([entry], readCommands)
    if (decoded.regionStyles[index] !== style || decoded.regionWindings[index] !== geometry.fillRule)
      throw new Error('FIG 混合填充与源区域不符')
    commands += geometry.fill.length
    if (commands > 131072) throw new Error('FIG 矢量路径超出命令预算')
    const child = node('vector', 0, 0, layer.width, layer.height)
    child.name = `Fill region ${index + 1}`
    child.vectorGeometry = geometry
    child.strokes = []
    if (style === 0) child.fills = layer.fills.slice()
    else {
      const matching = (source.styleOverrideTable || []).filter((candidate: any) => candidate.styleID === style)
      const definition = matching[0]
      const link = definition?.inheritFillStyleID
      if (matching.length !== 1 ||
          link && (link.sessionID !== 0xffffffff || link.localID !== 0xffffffff))
        throw new Error('FIG 混合填充区域缺少唯一可编辑填充样式')
      if (definition?.fillPaints === undefined) {
        child.fills = layer.fills.slice()
      } else {
        if (!Array.isArray(definition.fillPaints))
          throw new Error('FIG 混合填充区域缺少唯一可编辑填充样式')
        const mapped = definition.fillPaints.flatMap((p: any) => {
          const item = toPaint(p)
          return item ? [item] : []
        })
        if (!mapped.length && definition.fillPaints.length)
          throw new Error('FIG 混合填充区域缺少可表达的填充')
        child.fills = mapped
      }
    }
    return child
  })
  if (layer.strokes.length) {
    const stroke = node('vector', 0, 0, layer.width, layer.height)
    stroke.name = 'Source stroke'
    stroke.vectorGeometry = decoded.vectorGeometry
    stroke.fills = []
    stroke.strokes = layer.strokes
    children.push(stroke)
  }
  layer.kind = 'group'
  layer.fills = []
  layer.strokes = []
  layer.children = children.map(child => child.id)
  return children
}

function importFigDynamicStroke(layer: DesignNode, record: any, receipts: FigReceipts) {
  let settings: any
  if (record.dynamicStrokeSettings && typeof record.dynamicStrokeSettings === 'object') {
    settings = record.dynamicStrokeSettings
  } else if (record.complexStrokeProperties !== undefined) {
    const complex = record.complexStrokeProperties
    const entry = Array.isArray(complex)
      ? complex.find((item: any) => !item?.type || item.type === 'DYNAMIC') ?? complex[0]
      : complex
    if (entry && typeof entry === 'object') {
      if (!entry.type || entry.type === 'DYNAMIC') settings = entry.dynamicStrokeSettings ?? entry
      else figNote(receipts, layer.id, `complexStrokeProperties.type=${String(entry.type)}`)
    }
  }
  if (!settings || typeof settings !== 'object') return
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : 0
  const frequency = Math.max(0, Math.min(100, num(settings.frequency)))
  const wiggle = Math.max(0, Math.min(100, num(settings.wiggle)))
  const smoothen = Math.max(0, Math.min(1, num(settings.smoothen)))
  let seed: number | undefined
  if (typeof record.strokeSeed === 'bigint' && record.strokeSeed >= 0n) {
    seed = Number((record.strokeSeed ^ (record.strokeSeed >> 32n)) & 0xffffffffn) >>> 0
  } else if (typeof record.strokeSeed === 'string' && /^\d+$/.test(record.strokeSeed)) {
    const big = BigInt(record.strokeSeed)
    seed = Number((big ^ (big >> 32n)) & 0xffffffffn) >>> 0
  } else if (typeof record.strokeSeed === 'number' && Number.isFinite(record.strokeSeed) && record.strokeSeed >= 0) {
    const big = BigInt(Math.trunc(record.strokeSeed))
    seed = Number((big ^ (big >> 32n)) & 0xffffffffn) >>> 0
  }
  if (layer.kind === 'text' || layer.kind === 'slice' || layer.booleanOperation) {
    figNote(receipts, layer.id, 'dynamicStrokeSettings requires a non-boolean vector or shape')
    return
  }
  layer.dynamicStroke = seed !== undefined
    ? { frequency, wiggle, smoothen, seed }
    : { frequency, wiggle, smoothen }
}

function figNodeStrokePathClosed(layer: DesignNode): boolean {
  if (layer.kind === 'rectangle' || layer.kind === 'frame' || layer.kind === 'ellipse' ||
      layer.kind === 'polygon' || layer.kind === 'star' || layer.kind === 'section') return true
  if (layer.vectorGeometry) {
    const cmds = layer.vectorGeometry.stroke ?? layer.vectorGeometry.fill
    return Array.isArray(cmds) && cmds.some(item => item === 'close')
  }
  if (layer.network && layer.network.edges.length > 0) {
    const deg = new Map<string, number>()
    for (const e of layer.network.edges) {
      deg.set(e.from, (deg.get(e.from) ?? 0) + 1)
      deg.set(e.to, (deg.get(e.to) ?? 0) + 1)
    }
    return deg.size > 0 && [...deg.values()].every(d => d === 2)
  }
  return false
}

function importFigVariableWidthPoints(layer: DesignNode, record: any, receipts: FigReceipts) {
  const entries = record.variableWidthPoints
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > 512) return
  if (!layer.strokes.length || layer.kind === 'text') return
  if (layer.network) {
    const deg = new Map<string, number>()
    for (const e of layer.network.edges) {
      const df = (deg.get(e.from) ?? 0) + 1
      const dt = (deg.get(e.to) ?? 0) + 1
      if (df > 2 || dt > 2) {
        figNote(receipts, layer.id, 'variableWidthPoints requires an unbranched stroke path')
        return
      }
      deg.set(e.from, df)
      deg.set(e.to, dt)
    }
  }
  const segCount = layer.network
    ? Math.max(1, layer.network.edges.length)
    : (layer.kind === 'ellipse' ? 4 : 1)
  const multiSeg = segCount > 1 && entries.some((e: any) => typeof e?.segmentId === 'number' && e.segmentId > 0)
  const rawPoints: Array<{ position: number; left: number; right: number }> = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue
    const rawPos = entry.position
    if (typeof rawPos !== 'number' || !Number.isFinite(rawPos)) continue
    const seg = typeof entry.segmentId === 'number' && Number.isFinite(entry.segmentId) ? Math.max(0, Math.trunc(entry.segmentId)) : 0
    const clampedPos = Math.max(0, Math.min(1, rawPos))
    const position = multiSeg
      ? Math.max(0, Math.min(1, (Math.min(seg, segCount - 1) + clampedPos) / segCount))
      : clampedPos
    const ascent = typeof entry.ascent === 'number' && Number.isFinite(entry.ascent) ? entry.ascent : 0.5
    const descent = typeof entry.descent === 'number' && Number.isFinite(entry.descent) ? entry.descent : 0.5
    rawPoints.push({
      position,
      left: Math.max(0, Math.min(4, ascent * 2)),
      right: Math.max(0, Math.min(4, descent * 2)),
    })
  }
  if (!rawPoints.length) return
  rawPoints.sort((a, b) => a.position - b.position)
  const points: Array<{ position: number; left: number; right: number }> = []
  for (const pt of rawPoints) {
    if (!points.length || Math.abs(pt.position - points[points.length - 1].position) >= 1e-5) points.push(pt)
  }
  if (points.length === 1 && points[0].position > 1e-4 && points[0].position < 1 - 1e-4) {
    points.unshift({ position: 0, left: 1, right: 1 })
    points.push({ position: 1, left: 1, right: 1 })
  } else if (points.length >= 2 && points[0].position === 0 && points[points.length - 1].position === 1 &&
      (Math.abs(points[0].left - points[points.length - 1].left) > 1e-9 ||
       Math.abs(points[0].right - points[points.length - 1].right) > 1e-9) &&
      figNodeStrokePathClosed(layer)) {
    points[points.length - 1] = { position: 1, left: points[0].left, right: points[0].right }
  }
  for (const s of layer.strokes) {
    s.widthProfile = points.map(p => ({ ...p }))
  }
}

/** Rust admits the two ends. A missing layer box keeps the uniform radius and names the limit. */
export function mapFigBlurEffect(
  effectRecord: object,
  kind: string,
  size: [number, number] | undefined,
  note?: (message: string) => void,
): { radius?: number; gradientBlur?: Effect['gradientBlur'] } {
  if (kind !== 'background-blur' && kind !== 'blur') return {}
  const decision = JSON.parse(fig_progressive_background_json(
    JSON.stringify(effectRecord),
    size && Number.isFinite(size[0]) ? size[0] : Number.NaN,
    size && Number.isFinite(size[1]) ? size[1] : Number.NaN,
    kind,
  )) as { radius?: number; gradientBlur?: Effect['gradientBlur']; note?: string }
  if (decision.note) note?.(decision.note)
  return decision
}

export function importFig(bytes: Uint8Array, name = '导入 FIG'): ImportedDesign & {
  backend: 'typescript-fig'; instanceTextLayouts: FigInstanceTextLayout[]
} {
  const { data, files } = decodeFig(bytes),
    doc = blank(name),
    warnings = boundedImportWarnings(),
    source: any[] = data.nodeChanges || []
  assertFigSourceLayerCount(source.length)
  const capEntries: [string, Stroke['cap'], StrokeMarker][] = JSON.parse(fig_stroke_caps_json())
  const strokeCaps = new Map(capEntries.map(([name, cap, marker]) => [name, { cap, marker }]))
  const records = new Map<string, any>()
  for (const n of source) {
    const id = guid(n.guid)
    if (n.phase === 'REMOVED') records.delete(id)
    else records.set(id, { ...records.get(id), ...n })
  }
  const p3 = [...records.values()].some(r => !r.internalOnly && r.type === 'DOCUMENT' &&
    (r.documentColorProfile === 'DISPLAY_P3' || r.colorProfile === 'DISPLAY_P3'))
  const colorSpace: FigColorSpace = p3 ? 'display-p3' : 'srgb'
  if (p3) {
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: colorSpace }
    doc.rasterProfile = 'figma'
  }
  for (const record of records.values()) {
    if (record.internalOnly && record.type !== 'DOCUMENT' && record.type !== 'CANVAS') continue
    for (const profile of [record.documentColorProfile, record.colorProfile])
      if (profile !== undefined && (p3 ? profile !== 'DISPLAY_P3' : !['LEGACY', 'SRGB'].includes(profile)))
        throw new Error(`FIG 色域 ${profile} 暂不能无损导入；请保留原文件，或从 Figma 导出明确转换为 sRGB 的副本`)
    if (record.interpolationColorSpace !== undefined && record.interpolationColorSpace !== 'DEFAULT')
      throw new Error(`FIG 插值色彩空间 ${record.interpolationColorSpace} 暂不能无损导入；原文件未修改`)
  }
  const ids = new Map([...records.keys()].map((id) => [id, uid()])),
    blobs = data.blobs || [],
    reverseZ = new Set<string>()
  const receipts: FigReceipts = new Map()
  const sourceGeom = new Map<string, { width: number; height: number; transform: Matrix }>()
  const resolveLayer = (g: any) => {
    const source = guid(g)
    const record = records.get(source)
    if (!record || record.internalOnly || record.type === 'DOCUMENT' || record.type === 'CANVAS') return undefined
    return ids.get(source)
  }
  const keepFonts = (layer: DesignNode, record: any, afterRuns?: () => void) => {
    const slots: import('./import-fig-text').WeightSlots = {ranges:[]}
    const importedFonts = importFigTextRuns(layer, record, warnings, colorSpace, slots)
    const initialSpans = (layer.textRuns ?? []).map((run, i) => ({
      start: run.start,
      end: run.end,
      font: importedFonts.runs[String(i)],
      digest: importedFonts.runDigests?.[String(i)],
    }))
    afterRuns?.()
    if (layer.textRuns?.length && initialSpans.length) {
      const remappedRuns: Record<string, string> = {}
      const remappedDigests: Record<string, string> = {}
      for (let i = 0; i < layer.textRuns.length; i++) {
        const run = layer.textRuns[i]
        const origin = initialSpans.find(s => s.start <= run.start && run.end <= s.end)
        if (!origin) continue
        if (origin.font) remappedRuns[String(i)] = origin.font
        if (origin.digest) remappedDigests[String(i)] = origin.digest
      }
      importedFonts.runs = remappedRuns
      if (Object.keys(remappedDigests).length) importedFonts.runDigests = remappedDigests
      else delete importedFonts.runDigests
      if (slots.ranges.length) {
        const remappedSlots: [number, number, number][] = []
        for (const run of layer.textRuns) {
          const hit = slots.ranges.find(([s, e]) => s <= run.start && run.end <= e)
          if (hit) remappedSlots.push([run.start, run.end, hit[2]])
        }
        slots.ranges = remappedSlots
      }
      if (slots.names?.ranges.length) {
        const remappedNames: typeof slots.names.ranges = []
        for (const run of layer.textRuns) {
          const hit = slots.names.ranges.find(([s, e]) => s <= run.start && run.end <= e)
          if (hit) remappedNames.push([run.start, run.end, hit[2]])
        }
        slots.names.ranges = remappedNames
      }
    }
    if (slots.layer !== undefined || slots.ranges.length || slots.names) {
      const base = importedFonts.style ?? 'default'
      const runs = (layer.textRuns ?? []).map((r,i) =>
        [r.start, r.end, importedFonts.runs[String(i)] ?? base, r.variations !== undefined])
      const sourceWeightAxes = fig_weight_slots_json(JSON.stringify([slots,layer.text,base,runs]))
      receipts.set(layer.id, {...receipts.get(layer.id), sourceWeightAxes})
    }
    if (importedFonts.style || Object.keys(importedFonts.runs).length) {
      doc.designSystem ??= emptySystem()
      doc.designSystem.fontSources ??= {}
      doc.designSystem.fontSources[layer.id] = importedFonts
      warnings.add(`字体 ${record.fontName?.family || importedFonts.style || '片段字体'} 尚需匹配，已保留文字内容`)
    }
  }
  const getBlob = (index: number) => {
    const b = blobs[index]?.bytes
    if (!(b instanceof Uint8Array)) throw new Error('FIG 缺少二进制资源')
    return b
  }
  const readGeometry = figGeometryReader()
  const readCommands = (index: number) =>
    readGeometry(`fill/${index}`, () => decode_fig_fill_commands_json(getBlob(index)))
  const sourceGeometry = (network: NonNullable<DesignNode['network']>) => {
    const input = JSON.stringify(network)
    const encoded = input.length <= 8192
      ? readGeometry('path/' + input, () => network_geometry_json(input))
      : network_geometry_json(input)
    return JSON.parse(encoded) as NonNullable<DesignNode['vectorGeometry']>
  }
  const imageUris = new WeakMap<Uint8Array, string>()
  const toPaint = (p: any, note?: (message: string) => void, nodeIdForRetain?: string): Paint | undefined => {
    if (p.interpolationColorSpace !== undefined && p.interpolationColorSpace !== 'DEFAULT')
      throw new Error(`FIG 渐变插值色彩空间 ${p.interpolationColorSpace} 暂不能无损导入；原文件未修改`)
    if (p.type === 'PATTERN' || p.type === 'VIDEO' || p.type === 'EMOJI') {
      if (nodeIdForRetain) {
        const current = receipts.get(nodeIdForRetain) ?? {}
        const list: unknown[] = current.figRetainedPaints ? JSON.parse(current.figRetainedPaints) : []
        list.push(p)
        figPreserveRaw(receipts, nodeIdForRetain, 'figRetainedPaints', list)
      }
      if (p.type === 'PATTERN' && p.sourceNodeId) {
        const sourceRecord = records.get(guid(p.sourceNodeId))
        const sourceImage = Array.isArray(sourceRecord?.fillPaints)
          ? sourceRecord.fillPaints.find((item: any) => item?.type === 'IMAGE' && item?.visible !== false)
          : undefined
        if (sourceImage) {
          try {
            const tileScale = typeof p.scale === 'number' && Number.isFinite(p.scale) && p.scale >= 0.01 && p.scale <= 100 ? p.scale : 1
            const tiled = toPaint({ ...sourceImage, imageScaleMode: 'TILE', scale: tileScale, opacity: (p.opacity ?? 1) * (sourceImage.opacity ?? 1), visible: p.visible !== false, blendMode: p.blendMode ?? sourceImage.blendMode }, note)
            if (tiled) return tiled
          } catch { /* fall through to metadata retention */ }
        }
      }
      note?.(`paintType=${p.type}`)
      warnings.add(`FIG 填充 ${p.type} 暂不能绘制，已保留为源元数据`)
      return undefined
    }
    const kind: Paint['kind'] = (
      {
        SOLID: 'solid',
        GRADIENT_LINEAR: 'linear',
        GRADIENT_RADIAL: 'radial',
        GRADIENT_ANGULAR: 'angular',
        GRADIENT_DIAMOND: 'diamond',
        IMAGE: 'image',
      } as Record<string, Paint['kind']>
    )[p.type]
    if (!kind) throw new Error(`FIG 填充 ${p.type} 暂不支持`)
    const mappedPaintBlend = figBlendMode(p.blendMode)
    const result = {
      ...paint(rgb(p.color, colorSpace), kind),
      opacity: (p.opacity ?? 1) * (p.type === 'SOLID' ? (p.color?.a ?? 1) : 1),
      visible: p.visible !== false,
      blend: (mappedPaintBlend && mappedPaintBlend !== 'pass-through' ? mappedPaintBlend : 'normal') as Paint['blend'],
    }
    if (p.stops)
      result.stops = p.stops.map((s: any) => ({
        offset: s.position ?? s.offset,
        color: gradientStopColor(s.color, colorSpace),
      }))
    // FIG maps normalized node coordinates into gradient/image UV space;
    // Paint stores UV -> normalized node coordinates, so all gradients and
    // CROP/STRETCH images invert `p.transform` once.
    if (kind === 'linear' || ((kind === 'radial' || kind === 'angular' || kind === 'diamond') && p.transform)) {
      result.angle = 0
      const m = matrix(p.transform)
      if (mayBeSingular(m)) {
        note?.(`singular ${kind} gradient transform`)
        return undefined
      }
      result.transform = inverse(m)
    }
    if (kind === 'image') {
      const hash = Array.from(p.image?.hash || [], (v: any) =>
        Number(v).toString(16).padStart(2, '0'),
      ).join('')
      const bytes =
        files[`images/${hash}`] ||
        (p.image?.dataBlob !== undefined ? getBlob(p.image.dataBlob) : undefined)
      if (!bytes) {
        if (p.visible === false || (typeof p.opacity === 'number' && p.opacity <= 0)) {
          note?.('missing invisible image fill')
          warnings.add('FIG 隐藏图片填充缺少图片资源，已跳过该隐藏填充')
          return undefined
        }
        throw new Error('FIG 缺少图片资源')
      }
      let image = imageUris.get(bytes)
      if (image === undefined) {
        const mime = bytes[0] === 137 ? 'png' : bytes[0] === 255 ? 'jpeg'
          : String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' ? 'webp' : undefined
        if (!mime) throw new Error('FIG 图片格式暂不支持')
        image = `data:image/${mime};base64,${bytesData(bytes)}`
        imageUris.set(bytes, image)
      }
      result.image = image
      result.adjust = figImageAdjust(p)
      if (p.imageScaleMode !== undefined && !['STRETCH','FIT','FILL','TILE','CROP'].includes(p.imageScaleMode))
        throw new Error(`FIG 图片缩放 ${p.imageScaleMode} 暂不支持`)
      if (p.imageScaleMode === 'TILE') result.tile = figImageTile(p)

      result.fit =
        p.imageScaleMode === 'FIT'
          ? 'contain'
          : p.imageScaleMode === 'STRETCH' || p.imageScaleMode === 'CROP'
            ? 'stretch'
            : 'cover'
      if ((p.imageScaleMode === 'CROP' || p.imageScaleMode === 'STRETCH') && p.transform) {
        const m = matrix(p.transform)
        if (mayBeSingular(m)) {
          note?.('singular image crop transform')
          return undefined
        }
        const inv = inverse(m)
        if (!inv.every(v => Number.isFinite(v) && Math.abs(v) <= 1e7) || mayBeSingular(inv)) {
          note?.('singular image crop transform')
          return undefined
        }
        const isIdentity = inv[0] === 1 && inv[1] === 0 && inv[2] === 0 && inv[3] === 1 && inv[4] === 0 && inv[5] === 0
        if (p.imageScaleMode === 'CROP' || !isIdentity) {
          result.transform = inv
        }
      }
    }
    return result
  }
  const clampBorderWeight = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(10000, value)) : 0
  const strokesOf = (record: any, note?: (message: string) => void, supportsIndividual = false): Stroke[] => {
    let strokeWidth = clampBorderWeight(record.strokeWeight ?? 1)
    if (record.borderStrokeWeightsIndependent && record.strokePaints?.length) {
      const borders = [record.borderTopWeight, record.borderRightWeight, record.borderBottomWeight, record.borderLeftWeight]
        .map((value) => value === undefined ? strokeWidth : clampBorderWeight(value))
      if (borders.every((value: number) => Math.abs(value - borders[0]) < 1e-9)) {
        strokeWidth = borders[0]
      } else if (!supportsIndividual) {
        // Non-rectangular layer: record the four edges instead of dropping the node.
        note?.('borderStrokeWeightsIndependent(non-uniform)')
        warnings.add('FIG 独立非均匀边描边已保留统一线宽，四边宽度尚未分别绘制')
      }
    }
    const dash: unknown = record.dashPattern ?? []
    if (!Array.isArray(dash) || dash.some((value) => !Number.isFinite(value) || value < 0))
      throw new Error('FIG 虚线参数暂不能无损表达；原文件未修改')
    if (dash.length > 0 && dash.every((value) => value === 0)) {
      note?.('zero dashPattern')
      warnings.add('FIG 全零虚线参数已按实线导入')
    }
    const normalizedDash = dash.map((value: number) =>
      value > 0 && value < 1e-6 ? (value >= 5e-7 ? 1e-6 : 0) : value,
    )
    const dashString = normalizedDash.every((value) => value === 0) ? '' : normalizedDash.join(' ')
    const mappedCap = figStrokeCap(record.strokeCap, warnings)
    const miterLimit = record.miterLimit === undefined ? undefined : figMiterLimit(record.miterLimit)
    if (record.miterLimit !== undefined && miterLimit === undefined)
      note?.(`miterLimit=${JSON.stringify(record.miterLimit)}`)
    return (record.strokePaints || []).flatMap((p: any) => {
      const mapped = toPaint(p, note)
      return mapped ? [{
        ...stroke(),
        paint: mapped,
        width: strokeWidth,
        dash: dashString,
        align: figStrokeAlign(record.strokeAlign),
        cap: mappedCap.cap,
        join: figStrokeJoin(record.strokeJoin),
        ...(miterLimit !== undefined && miterLimit !== 4 ? { miterLimit } : {}),
        ...(mappedCap.endMarker ? { endMarker: mappedCap.endMarker } : {}),
      }] : []
    })
  }
  const effectsOf = (record: any, note?: (message: string) => void, size?: [number, number]): Effect[] => (record.effects || [])
    .map((x: any) => {
    const kind = (
      {
        DROP_SHADOW: 'shadow',
        INNER_SHADOW: 'inner-shadow',
        LAYER_BLUR: 'blur',
        FOREGROUND_BLUR: 'blur',
        BACKGROUND_BLUR: 'background-blur',
        GLASS: 'glass',
        GRAIN: 'texture',
        NOISE: 'noise',
      } as Record<string, Parameters<typeof effect>[0]>
    )[x.type]
    if (!kind) throw new Error(`FIG 效果 ${x.type} 暂不支持`)
    if (kind === 'glass' && x.bevelSize !== undefined && (!Number.isFinite(x.bevelSize) || x.bevelSize < 0.001 || x.bevelSize > 1000))
      throw new Error('FIG 玻璃倒角宽度无效；原文件未修改')
    if (kind === 'glass' && x.reflectionDistance !== undefined &&
      (!Number.isFinite(x.reflectionDistance) || x.reflectionDistance < 0 || x.reflectionDistance > 1))
      throw new Error('FIG 玻璃光线扩散无效；原文件未修改')
    if (
      kind === 'glass' &&
      (![
        x.refractionRadius,
        x.refractionIntensity,
        x.chromaticAberration,
        x.specularAngle,
        x.specularIntensity,
      ].some((v) => v !== undefined) ||
        ![
          x.refractionRadius,
          x.refractionIntensity,
          x.chromaticAberration,
          x.specularAngle,
          x.specularIntensity,
        ].every((v) => v === undefined || (typeof v === 'number' && Number.isFinite(v))))
    )
      throw new Error('FIG 玻璃参数不完整；原文件未修改')
    if (
      kind === 'texture' &&
      ((x.noiseSize !== undefined &&
        (!Number.isFinite(x.noiseSize?.x) ||
          !Number.isFinite(x.noiseSize?.y) ||
          x.noiseSize.x < 0 ||
          x.noiseSize.x > 10000 ||
          x.noiseSize.y < 0 ||
          x.noiseSize.y > 10000)) ||
        (x.clipToShape !== undefined && typeof x.clipToShape !== 'boolean'))
    )
      throw new Error('FIG 纹理参数不完整；原文件未修改')
    const mappedBlend = figBlendMode(x.blendMode)
    let effectBlend: Blend | undefined
    if (x.blendMode && x.blendMode !== 'NORMAL' && x.blendMode !== 'PASS_THROUGH') {
      if (mappedBlend && mappedBlend !== 'pass-through' && mappedBlend !== 'normal') effectBlend = mappedBlend
      else note?.(`effectBlendMode=${String(x.blendMode)}`)
    }
    const progressive = kind === 'background-blur' || kind === 'blur'
      ? mapFigBlurEffect(x, kind, size, note) : undefined
    let noiseParams: Effect['noise'] | undefined
    let noiseOpacity: number | undefined
    if (kind === 'noise') {
      const rawNoiseType = x.noiseType ?? 'MULTITONE'
      const noiseMode: 'monotone' | 'duotone' | 'multitone' =
        rawNoiseType === 'MONOTONE' ? 'monotone'
          : rawNoiseType === 'DUOTONE' ? 'duotone'
          : rawNoiseType === 'MULTITONE' ? 'multitone'
          : (note?.(`noiseType=${String(rawNoiseType)}`), 'multitone')
      const density = typeof x.density === 'number' && Number.isFinite(x.density)
        ? Math.max(0, Math.min(1, x.density))
        : 1
      let noiseSize: [number, number] = [1, 1]
      if (typeof x.noiseSize === 'number' && Number.isFinite(x.noiseSize) && x.noiseSize > 0) {
        const s = Math.max(0.001, Math.min(10000, x.noiseSize))
        noiseSize = [s, s]
      } else if (x.noiseSize && typeof x.noiseSize === 'object') {
        const sx = typeof x.noiseSize.x === 'number' && Number.isFinite(x.noiseSize.x) && x.noiseSize.x > 0
          ? Math.max(0.001, Math.min(10000, x.noiseSize.x))
          : 1
        const sy = typeof x.noiseSize.y === 'number' && Number.isFinite(x.noiseSize.y) && x.noiseSize.y > 0
          ? Math.max(0.001, Math.min(10000, x.noiseSize.y))
          : sx
        noiseSize = [sx, sy]
      }
      const secondaryColor = noiseMode === 'duotone'
        ? (x.secondaryColor ? gradientStopColor(x.secondaryColor, colorSpace) : '#ffffff')
        : undefined
      const seed = typeof x.seed === 'number' && Number.isInteger(x.seed)
        ? (x.seed >>> 0)
        : undefined
      noiseOpacity = noiseMode === 'multitone'
        ? (typeof x.opacity === 'number' && Number.isFinite(x.opacity)
            ? Math.max(0, Math.min(1, x.opacity))
            : Math.max(0, Math.min(1, x.color?.a ?? 1)))
        : typeof x.color?.a === 'number' && Number.isFinite(x.color.a)
          ? Math.max(0, Math.min(1, x.color.a))
          : typeof x.opacity === 'number' && Number.isFinite(x.opacity)
            ? Math.max(0, Math.min(1, x.opacity))
            : 1
      noiseParams = {
        mode: noiseMode,
        density,
        noiseSize,
        ...(secondaryColor !== undefined ? { secondaryColor } : {}),
        ...(seed !== undefined ? { seed } : {}),
      }
    }
    return {
      ...effect(kind),
      color: rgb(x.color, colorSpace),
      opacity: noiseOpacity ?? (x.color?.a ?? 1),
      ...(effectBlend ? { blend: effectBlend } : {}),
      amount: kind === 'noise' ? (noiseParams?.density ?? 1) : 0,
      x: x.offset?.x || 0,
      y: x.offset?.y || 0,
      radius: kind === 'noise' ? 0 : (progressive?.radius ?? (x.radius || 0)),
      spread: x.spread || 0,
      visible: x.visible !== false,
      ...(progressive?.gradientBlur ? { gradientBlur: progressive.gradientBlur } : {}),
      ...(kind === 'glass'
        ? {
            glass: {
              ...(x.bevelSize !== undefined && x.bevelSize !== 1 ? { bevelSize: x.bevelSize } : {}),
              ...(x.reflectionDistance ? { splay: x.reflectionDistance } : {}),
              depth: x.refractionRadius ?? 0,
              refraction: x.refractionIntensity ?? 0,
              dispersion: x.chromaticAberration ?? 0,
              lightAngle: x.specularAngle ?? 0,
              lightIntensity: x.specularIntensity ?? 0,
            },
          }
        : {}),
      ...(kind === 'texture'
        ? {
            texture: {
              noiseSize: (x.noiseSize
                ? [Math.max(0.001, x.noiseSize.x), Math.max(0.001, x.noiseSize.y)]
                : [8, 8]) as [number, number],
              clipToShape: x.clipToShape === true,
            },
          }
        : {}),
      ...(noiseParams ? { noise: noiseParams } : {}),
      ...(kind === 'shadow' ? { showShadowBehindNode: x.showShadowBehindNode === true } : {}),
    }
  })
  doc.pages = []
  for (const [key, r] of records) {
    if (!includeFigRecord(r, records, guid)) continue
    if (r.type === 'CANVAS') {
      const id = ids.get(key)!
      const guides = figGuides(r, id)
      doc.pages.push({
        id,
        name: r.name || '页面',
        children: [],
        background: pageBackground(r, colorSpace),
        ...(guides ? { guides } : {}),
      })
      continue
    }
    // Native FIG stores ordinary groups as resize-to-fit FRAME records.
    // They have no clipping/auto-layout frame semantics (desigma fig.rs).
    const nativeGroup = r.type === 'FRAME' && r.resizeToFit === true && r.isStateGroup !== true &&
      (r.stackMode === undefined || r.stackMode === 'NONE')
    const kind = nativeGroup ? 'group' : figNodeKind(r, warnings)
    const rawWidth = r.size?.x
    const rawHeight = r.size?.y
    const axis = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined
    const rawW = axis(rawWidth) ?? 100
    const rawH = axis(rawHeight) ?? 100
    const width = rawW > -1e-3 && rawW < 0 ? 0 : rawW
    const height = rawH > -1e-3 && rawH < 0 ? 0 : rawH
    const unresolvedSize = r.size !== undefined && (axis(rawWidth) === undefined || axis(rawHeight) === undefined)
    if (![width, height].every((v) => v >= 0 && v <= 1e7))
      throw new Error('FIG 图层尺寸无效；原文件未修改')
    const hairline = (kind === 'line' || kind === 'vector') && Math.max(width, height) > 0 && Math.min(width, height) < 0.01
    const zeroLine = hairline
    const n = node(zeroLine ? 'vector' : kind, 0, 0, Math.max(0.01, width), Math.max(0.01, height))
    if (zeroLine) {
      // The model requires a positive layout box; keep the authored path itself
      // exact instead of turning a horizontal/vertical line into a diagonal.
      n.network = {
        vertices: [{ id: '0', x: 0, y: 0 }, { id: '1', x: width, y: height }],
        edges: [{ id: '0', from: '0', to: '1' }], fillRule: 'nonzero',
      }
      warnings.add('零尺寸线条已保留为精确可编辑矢量路径，逻辑包围盒使用最小正尺寸')
    }
    n.id = ids.get(key)!
    if (unresolvedSize) figNote(receipts, n.id, `size=${String(rawWidth)},${String(rawHeight)}`)
    else if (!zeroLine && (width < 0.01 || height < 0.01)) figNote(receipts, n.id, `size=${width},${height}`)
    n.name = r.name || r.type
    const unresolvedTransform = r.transform != null && ['m00', 'm01', 'm10', 'm11'].every(k => Number.isNaN(r.transform[k]))
    const sourceTransform: Matrix = unresolvedTransform
      ? [1, 0, 0, 1, Number.isFinite(r.transform.m02) ? r.transform.m02 : 0, Number.isFinite(r.transform.m12) ? r.transform.m12 : 0]
      : figMatrix(r.transform)
    if (unresolvedTransform) figNote(receipts, n.id, 'transform=NaN')
    sourceGeom.set(n.id, { width, height, transform: sourceTransform })
    n.transform = sourceTransform
    if (r.scene3d || r.transform3d || r.transformOrigin) {
      const decision = JSON.parse(fig_spatial_json(JSON.stringify({
        kind: n.kind, graphic: n.graphic === true, width: n.width, height: n.height,
        scene3d: r.scene3d ?? null, transform3d: r.transform3d ?? null, transformOrigin: r.transformOrigin ?? null,
      }))) as { spatial?: DesignNode['spatial']; notes?: string[] }
      if (decision.spatial) n.spatial = decision.spatial
      for (const note of decision.notes ?? []) {
        figNote(receipts, n.id, note)
        warnings.add(note)
      }
    }
    n.visible = r.visible !== false
    n.locked = !!r.locked
    n.opacity = r.opacity ?? 1
    n.blend = (figBlendMode(r.blendMode) ?? String(r.blendMode || 'NORMAL')
      .toLowerCase()
      .replaceAll('_', '-')) as typeof n.blend
    n.mask = !!r.mask
    if (n.mask && r.maskType !== undefined && !['ALPHA', 'LUMINANCE', 'OUTLINE'].includes(r.maskType))
      throw new Error(`FIG 蒙版 ${r.maskType} 暂不支持；原文件未修改`)
    n.maskType = r.maskType === 'OUTLINE' ? 'outline' : r.maskType === 'LUMINANCE' ? 'luminance' : 'alpha'
    n.clip = kind === 'frame' && (typeof r.frameMaskDisabled === 'boolean' ? !r.frameMaskDisabled : r.clipsContent !== false)
    if ((kind === 'frame' || kind === 'section') && r.guides !== undefined) {
      const guides = figGuides(r, n.id)
      if (guides?.length) n.guides = guides
    }
    if (r.layoutGrids !== undefined) {
      const { grids, incomplete } = figLayoutGrids(r.layoutGrids)
      if (kind === 'frame' && grids.length) n.layoutGrids = grids
      if (incomplete || kind !== 'frame' && grids.length) {
        figNote(receipts, n.id, '部分布局网格不能编辑')
        warnings.add('部分 FIG 布局网格超出支持范围')
      }
    }
    if (r.exportSettings !== undefined) {
      const { settings, retainedFields, incomplete } = figExportSettings(r.exportSettings, true)
      if (settings.length) {
        n.exportSettings = settings
        if (doc.schemaVersion < 8) doc.schemaVersion = 8
        if (settings.some(s => s.format !== 'png' && s.format !== 'svg') && doc.schemaVersion < 10) doc.schemaVersion = 10
      }
      if (retainedFields?.length) {
        const entry = receipts.get(n.id) ?? {}
        entry.sketchExportFormatFields = JSON.stringify(retainedFields)
        receipts.set(n.id, entry)
        if (doc.schemaVersion < 4) doc.schemaVersion = 4
      }
      if (incomplete) {
        figNote(receipts, n.id, '部分导出预设选项不能执行')
        warnings.add('部分 FIG 导出预设选项超出支持范围')
      }
    }
    if (kind === 'frame' && r.scrollDirection !== undefined) {
      const overflow = figPrototypeOverflow(r.scrollDirection)
      if (overflow) n.prototypeOverflow = overflow
      else figNote(receipts, n.id, `scrollDirection=${String(r.scrollDirection)}`)
    }
    const clampRadius = (raw: unknown) => {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0
      if (raw > 1e7) {
        figNote(receipts, n.id, `cornerRadius=${raw}->1e7`)
        return 1e7
      }
      return Math.max(0, raw)
    }
    if (kind === 'polygon' || kind === 'star') { n.points = r.count ?? n.points; n.cornerRadius = clampRadius(r.cornerRadius ?? 0) }
    if (kind === 'ellipse' && r.arcData) {
      const arc = figArcData(r.arcData)
      if (arc) n.arc = arc
    }
    if (kind === 'star') n.innerRadius = r.starInnerScale ?? n.innerRadius
    n.fills = (r.fillPaints || r.backgroundPaints || []).flatMap((p: any) => {
      const mapped = toPaint(p, message => figNote(receipts, n.id, message), n.id)
      return mapped ? [mapped] : []
    })
    const canHaveIndividualStrokes = supportsIndividualStrokes(n) && r.type !== 'BOOLEAN_OPERATION'
    n.strokes = strokesOf(r, (message) => figNote(receipts, n.id, message), canHaveIndividualStrokes)
    if (canHaveIndividualStrokes && r.borderStrokeWeightsIndependent && r.strokePaints?.length) {
      const baseWeight = clampBorderWeight(r.strokeWeight ?? 1)
      const borders: [number, number, number, number] = [
        r.borderTopWeight === undefined ? baseWeight : clampBorderWeight(r.borderTopWeight),
        r.borderRightWeight === undefined ? baseWeight : clampBorderWeight(r.borderRightWeight),
        r.borderBottomWeight === undefined ? baseWeight : clampBorderWeight(r.borderBottomWeight),
        r.borderLeftWeight === undefined ? baseWeight : clampBorderWeight(r.borderLeftWeight),
      ]
      if (!borders.every((value) => Math.abs(value - borders[0]) < 1e-9)) n.strokeWeights = borders
    }
    n.radii = [
      clampRadius(r.rectangleTopLeftCornerRadius ?? r.cornerRadius ?? 0),
      clampRadius(r.rectangleTopRightCornerRadius ?? r.cornerRadius ?? 0),
      clampRadius(r.rectangleBottomRightCornerRadius ?? r.cornerRadius ?? 0),
      clampRadius(r.rectangleBottomLeftCornerRadius ?? r.cornerRadius ?? 0),
    ]
    n.smoothing = r.cornerSmoothing || 0
    n.effects = effectsOf(r, message => figNote(receipts, n.id, message), [n.width, n.height])
    if (typeof r.scrollBehavior === 'string' && !['SCROLLS', 'SCROLLS_WITH_PARENT'].includes(r.scrollBehavior)) {
      const kept = receipts.get(n.id) ?? {}
      kept.figScrollBehavior = r.scrollBehavior
      receipts.set(n.id, kept)
      if (r.scrollBehavior === 'FIXED_WHEN_CHILD_OF_SCROLLING_FRAME' || r.scrollBehavior === 'FIXED_WHEN_SCROLLING')
        n.fixedToViewport = true
      else if (r.scrollBehavior === 'STICKY_SCROLLS') n.stickyScroll = true
      else figNote(receipts, n.id, `scrollBehavior=${r.scrollBehavior} 已保留为源元数据`)
    }
    const mixedRegions = figMixedVectorRegions(r, n, getBlob, readCommands, toPaint)
    if (mixedRegions) {
      for (const child of mixedRegions) doc.nodes[child.id] = child
    } else if (r.vectorData?.vectorNetworkBlob !== undefined) {
      const normalized=r.vectorData.normalizedSize
      const axis=(nodeSize:number,source:number|undefined)=>{
        if(source===undefined)return 1
        const value=nodeSize/source
        return Number.isFinite(value)&&value>0?value:1
      }
      const sx=axis(n.width,normalized?.x),sy=axis(n.height,normalized?.y)
      try{
        const piece=vectorBlob(getBlob(r.vectorData.vectorNetworkBlob),sx,sy,warnings,r,readGeometry)
        if(piece.strokeCap||piece.strokeJoin){
          const cap=piece.strokeCap?figStrokeCap(piece.strokeCap,warnings):undefined
          const join=piece.strokeJoin?figStrokeJoin(piece.strokeJoin):undefined
          n.strokes=n.strokes.map(item=>({...item,...(cap?{cap:cap.cap,...(cap.endMarker?{endMarker:cap.endMarker}:{})}:{}),...(join?{join}:{})}))
        }
        const {strokeCap: _strokeCap, strokeJoin: _strokeJoin, ...geometry}=piece
        if (r.type === 'TEXT_PATH' && geometry.network) {
          const chainLen = figSingleChainLength(geometry.network)
          if (chainLen !== undefined) {
            const rawT = typeof r.textPathStart?.tValue === 'number' && Number.isFinite(r.textPathStart.tValue) ? r.textPathStart.tValue : 0
            n.textPath = {
              network: geometry.network,
              offset: Math.max(0, Math.min(1e7, rawT * chainLen)),
              normal: 0,
              reverse: r.textPathStart?.forward === false,
            }
          }
        }
        // Rounded rectangles already own their corner radii. A derived outline
        // is not a second authoritative path on a non-vector layer.
        if (n.kind !== 'vector') delete geometry.vectorGeometry
        if (n.kind !== 'vector' && n.kind !== 'line') delete geometry.network
        Object.assign(n,geometry)
      }
      catch(error){warnings.add(`FIG 矢量 ${n.name||n.id} 的网络几何未能解码，已保留包围盒：${error instanceof Error?error.message:error}`)}
    }
    if(!mixedRegions&&(r.type==='VECTOR'||r.type==='BRUSH')&&Array.isArray(r.fillGeometry)&&r.fillGeometry.length){
      const outline = figBakedGeometry(r.fillGeometry, readCommands)
      const source=n.vectorGeometry??(n.network ? sourceGeometry(n.network) : undefined)
      if(!source&&!r.strokeBrushGuid&&n.strokes.some(s=>s.visible&&s.width>0))throw Error('FIG 仅提供填充轮廓，缺少可精确保留描边的路径')
      // Ordinary vectors retain their separate edit/stroke path even when the
      // current file has no stroke paint yet.
      const strokePath = source && !r.strokeBrushGuid && (r.type === 'VECTOR' || n.strokes.length)
        ? { stroke: source.stroke ?? source.fill } : {}
      const cornerSource = r.type === 'VECTOR' && !r.strokeBrushGuid ? n.vectorGeometry?.cornerSource : undefined
      n.vectorGeometry = { ...outline, ...strokePath, ...(cornerSource ? { cornerSource } : {}) }
      delete n.network
    }
    if (r.type === 'BRUSH') {
      figNote(receipts, n.id, `brushType=${r.brushType ?? 'unknown'}`)
      if (!n.vectorGeometry && !n.network) warnings.add(`FIG 笔刷预设「${n.name}」缺少可用轮廓`)
    }
    applyFigFacet(n, r, resolveLayer, receipts, warnings)
    if (r.type === 'STICKY' || r.type === 'CODE_BLOCK' || r.type === 'SHAPE_WITH_TEXT') {
      n.text = r.textData?.characters || ''
      if (Number.isFinite(r.fontSize)) n.fontSize = Math.max(1, r.fontSize)
      if (r.type === 'CODE_BLOCK') {
        if (!n.fills.length) n.fills = [paint('#24292f')]
        n.clip = true
      }
      if (r.type === 'STICKY') keepFonts(n, r)
    }
    if (kind === 'text') {
      n.text = r.textData?.characters || ''
      n.fontSize = r.fontSize || 16
      n.textStyle = {
        ...defaultTextStyle(),
        wrap: r.textAutoResize !== 'WIDTH_AND_HEIGHT',
        paragraphSpacing: r.paragraphSpacing || 0,
        paragraphIndent: r.paragraphIndent || 0,
        ...(Number.isFinite(r.listSpacing) && r.listSpacing >= 0 && r.listSpacing <= 10000
          ? { listSpacing: r.listSpacing } : {}),
        align:
          r.textAlignHorizontal === 'CENTER'
            ? 'center'
            : r.textAlignHorizontal === 'RIGHT'
              ? 'end'
              : r.textAlignHorizontal === 'JUSTIFIED'
                ? 'justify'
                : 'start',
      }
      applyFigTextLayout(n.textStyle, r, warnings)
      const textCase = figTextCase(r.textCase)
      if (textCase && textCase !== 'original') n.textStyle.textCase = textCase
      else if (r.textCase && !textCase) warnings.add(`文字大小写 ${r.textCase} 尚需核对`)
      // Preserve authoring metrics instead of silently using 1.35em/zero.
      if (r.lineHeight?.units === 'PIXELS' && Number.isFinite(r.lineHeight.value)) {
        const pixels = r.lineHeight.value
        if (pixels < .1 || pixels > 40960) figNote(receipts, n.id, `lineHeight=${pixels}px`)
        else n.textStyle.lineHeightPixels = pixels
        n.textStyle.lineHeight = Math.max(.1, Math.min(10, pixels / n.fontSize))
        n.textStyle.lineBoxBaseline = 'figma-pixel-leading'
      }
      const lineUnits = r.lineHeight?.units
      if ((lineUnits === 'PERCENT' || lineUnits === 'RAW') && Number.isFinite(r.lineHeight.value)) {
        const percent = lineUnits === 'PERCENT'
        const ratio = percent ? r.lineHeight.value / 100 : r.lineHeight.value
        if (ratio < .1 || ratio > 10) figNote(receipts, n.id, `lineHeight=${r.lineHeight.value}${percent ? '%' : 'em'}`)
        n.textStyle.lineHeight = Math.max(.1, Math.min(10, ratio))
        if (hasFigAutomaticLineHeight(r, n.fontSize)) {
          n.textStyle.lineHeightAuto = true
          n.textStyle.lineBoxBaseline = 'figma-font-metrics'
        } else {
          n.textStyle.lineBoxBaseline = 'figma-pixel-leading'
        }
      }
      if (r.letterSpacing?.units === 'PIXELS') n.textStyle.letterSpacing = r.letterSpacing.value
      if (r.letterSpacing?.units === 'PERCENT') n.textStyle.letterSpacing = r.letterSpacing.value * n.fontSize / 100
      keepFonts(n, r, () => {
        importFigTextExtras(n, r, warnings)
        const listNotes: string[] = []
        importFigTextLists(n, r, { add(message) { listNotes.push(String(message)); warnings.add(message) } })
        for (const message of listNotes) figNote(receipts, n.id, message)
      })
    }
    if (r.variableConsumptionMap) {
      const kept = receipts.get(n.id) ?? {}
      kept.figVariableConsumption = JSON.stringify(r.variableConsumptionMap)
      receipts.set(n.id, kept)
    }
    if (Array.isArray(r.variableModeBySetMap?.entries) && r.variableModeBySetMap.entries.length) {
      const kept = receipts.get(n.id) ?? {}
      kept.figVariableModes = JSON.stringify(r.variableModeBySetMap)
      receipts.set(n.id, kept)
    }
    if (r.type === 'SYMBOL') n.component = { variants: {}, properties: {} }
    if (r.type === 'INSTANCE') n.instance = { componentId: '', overrides: {}, propertyValues: {} }
    if (r.type === 'BOOLEAN_OPERATION') n.network = { vertices: [], edges: [], fillRule: 'evenodd' }
    if (r.type === 'BOOLEAN_OPERATION') {
      const operations = { UNION: 'union', SUBTRACT: 'subtract', INTERSECT: 'intersect', XOR: 'exclude' } as const
      const operation = r.booleanOperation ?? 'UNION'
      if (!(operation in operations)) throw new Error(`FIG 布尔运算 ${operation} 暂不支持；原文件未修改`)
      n.booleanOperation = operations[operation as keyof typeof operations]
      const hasStrokeOutline = Array.isArray(r.strokeGeometry) && r.strokeGeometry.length > 0
      const hasFillOutline = Array.isArray(r.fillGeometry) && r.fillGeometry.length > 0
      if (hasStrokeOutline &&
          !n.fills.some(p => p.visible && p.opacity > 0) && n.strokes.some(s => s.paint.visible && s.paint.opacity > 0)) {
        n.fills = n.strokes.map(s => s.paint)
        n.strokes = []
        const source = receipts.get(n.id) ?? {}
        source.figBooleanStrokeOperands = 'true'
        receipts.set(n.id, source)
      } else if (n.booleanOperation === 'union' && !hasFillOutline && !hasStrokeOutline) {
        const source = receipts.get(n.id) ?? {}
        source.figBooleanStrokeOperands = 'unbaked-union'
        receipts.set(n.id, source)
      }
    }
    importFigDynamicStroke(n, r, receipts)
    importFigVariableWidthPoints(n, r, receipts)
    importLayout(n, r, records.get(guid(r.parentIndex?.guid)), reverseZ, (message) => {
      figNote(receipts, n.id, message)
      if (message === 'stackCounterAlignItems=BASELINE')
        warnings.add('FIG 基线对齐已原样保留，当前布局仍使用起点，没有改记成其他对齐')
    })
    doc.nodes[n.id] = n
  }
  const pageById = new Map(doc.pages.map((p) => [p.id, p]))
  const ordered = [...records].sort((a, b) => {
    const left = String(a[1].parentIndex?.position || ''),
      right = String(b[1].parentIndex?.position || '')
    return left < right ? -1 : left > right ? 1 : 0
  })
  for (const [key, r] of ordered) {
    const id = ids.get(key)!,
      n = doc.nodes[id]
    if (!n) continue
    const parent = ids.get(guid(r.parentIndex?.guid))
    const children =
      parent && (doc.nodes[parent]?.children || pageById.get(parent)?.children)
    if (!children) throw new Error('FIG 图层父节点缺失')
    children.push(id)
  }
  for (const [key, r] of ordered) {
    if (r.type !== 'STICKY' && r.type !== 'CODE_BLOCK' && r.type !== 'SHAPE_WITH_TEXT') continue
    const id = ids.get(key)!,
      parent = doc.nodes[id]
    if (!parent || parent.children.some((cid) => doc.nodes[cid]?.kind === 'text')) continue
    const insetX = parent.width > 32 ? 16 : 0
    const insetY = parent.height > 32 ? 16 : 0
    const textNode = node(
      'text',
      insetX,
      insetY,
      Math.max(1, parent.width - insetX * 2),
      Math.max(1, parent.height - insetY * 2),
    )
    textNode.name = r.type === 'CODE_BLOCK' ? 'Code' : 'Text'
    textNode.text = parent.text
    textNode.fontSize = Math.max(1, parent.fontSize || (r.type === 'CODE_BLOCK' ? 16 : 20))
    textNode.textStyle = {
      ...defaultTextStyle(),
      wrap: true,
      align: r.type === 'SHAPE_WITH_TEXT' ? 'center' : 'start',
    }
    if (parent.textRuns?.length) textNode.textRuns = structuredClone(parent.textRuns)
    const solidFill = parent.fills.find((p) => p.visible && p.kind === 'solid')
    const darkBg = (() => {
      if (!solidFill) return r.type === 'CODE_BLOCK'
      const hex = /^#([0-9a-f]{6})$/i.exec(solidFill.color.trim())
      if (!hex) return r.type === 'CODE_BLOCK'
      const v = parseInt(hex[1], 16)
      const rr = ((v >> 16) & 255) / 255
      const gg = ((v >> 8) & 255) / 255
      const bb = (v & 255) / 255
      return 0.2126 * rr + 0.7152 * gg + 0.0722 * bb < 0.45
    })()
    textNode.fills = [paint(darkBg ? '#e6edf3' : '#242424')]
    textNode.strokes = []
    textNode.constraints = {
      horizontal: 'stretch',
      vertical: 'stretch',
      referenceWidth: parent.width,
      referenceHeight: parent.height,
    }
    doc.nodes[textNode.id] = textNode
    parent.children.push(textNode.id)
  }
  for (const [key, record] of records) {
    const layer = doc.nodes[ids.get(key)!]
    if (layer?.booleanOperation && !layer.children.length && (Number.isNaN(record.size?.x) || Number.isNaN(record.transform?.m00))) {
      figNote(receipts, layer.id, `booleanOperation=${layer.booleanOperation}(empty)`)
      delete layer.booleanOperation
      continue
    }
    if (layer?.booleanOperation && layer.children.length > 64) {
      const source = receipts.get(layer.id) ?? {}
      const entries = source.figBooleanStrokeOperands === 'true' ? record.strokeGeometry : record.fillGeometry
      if (Array.isArray(entries) && entries.length && !entries.some(item => (item.styleID ?? 0) !== 0)) {
        try {
          const geometry = figBakedGeometry(entries, readCommands)
          for (const cid of layer.children) {
            if (doc.nodes[cid]) doc.nodes[cid].visible = false
          }
          const baked = node('vector', 0, 0, layer.width, layer.height)
          baked.name = 'Baked boolean outline'
          baked.vectorGeometry = geometry
          baked.fills = layer.fills
          baked.strokes = layer.strokes
          doc.nodes[baked.id] = baked
          layer.children.push(baked.id)
          const opName = layer.booleanOperation
          layer.kind = 'group'
          layer.fills = []
          layer.strokes = []
          delete layer.booleanOperation
          delete layer.network
          figNote(receipts, layer.id, `booleanOperation=${opName}(>64 operands baked)`)
          warnings.add('FIG 布尔组超过 64 个操作数，已保留原操作数并使用预烘焙轮廓显示')
          continue
        } catch {
          warnings.add('部分 FIG 布尔轮廓无法读取，已保留可编辑的组合图层')
        }
      }
    }
    if (!layer?.booleanOperation || layer.strokes.some(s => s.paint.visible) || !layer.children.length || layer.children.length > 64) continue
    const source = receipts.get(layer.id) ?? {}
    const entries = source.figBooleanStrokeOperands === 'true' ? record.strokeGeometry : record.fillGeometry
    if (!Array.isArray(entries) || !entries.length || entries.some(item => (item.styleID ?? 0) !== 0)) continue
    try {
      const geometry = figBakedGeometry(entries, readCommands)
      const proof = fig_boolean_outline_key_json(
        JSON.stringify({ ...layer, vectorGeometry: geometry, network: undefined }),
        JSON.stringify(layer.children.map(id => doc.nodes[id])),
      )
      if (proof) {
        layer.vectorGeometry = geometry
        delete layer.network
        source.figBooleanOutlineKey = proof
        receipts.set(layer.id, source)
      }
    } catch {
      warnings.add('部分 FIG 布尔轮廓无法读取，已保留可编辑的组合图层')
    }
  }
  for (const id of reverseZ) {
    const layer = doc.nodes[id]
    if (!layer) continue
    layer.children.reverse()
    const bindings = receipts.get(id) ?? {}
    bindings.figStackReverseZIndex = 'true'
    receipts.set(id, bindings)
  }
  const booleanDescendants = new Set<string>()
  for (const layer of Object.values(doc.nodes)) {
    if (!layer.booleanOperation) continue
    const stack = [...layer.children]
    while (stack.length) {
      const cid = stack.pop()!
      if (booleanDescendants.has(cid)) continue
      booleanDescendants.add(cid)
      stack.push(...(doc.nodes[cid]?.children || []))
    }
  }
  let repeatExpandedEstimate = 0
  for (const [key, record] of records) {
    if (record.type !== 'TRANSFORM' || !Array.isArray(record.transformModifiers) || !record.transformModifiers.length) continue
    const layer = doc.nodes[ids.get(key)!]
    if (!layer || !layer.children.length || layer.mask || booleanDescendants.has(layer.id)) continue
    const visibleMods = record.transformModifiers.filter((mod: any) => mod && mod.visible !== false)
    if (!visibleMods.length) continue
    const firstChild = doc.nodes[layer.children[0]]
    if (!firstChild) continue
    const mapped = visibleMods
      .map((mod: any) => figRepeatFromModifier(mod, layer.width, layer.height, firstChild.width, firstChild.height))
      .filter((item: RepeatTransform | undefined): item is RepeatTransform => !!item)
    if (mapped.length !== visibleMods.length || mapped.length > 2) {
      figNote(receipts, layer.id, `transformModifiers=${visibleMods.length}`)
      continue
    }
    const factor = mapped.reduce((prod: number, item: RepeatTransform) => prod * item.count, 1)
    if (repeatExpandedEstimate + factor * Math.max(1, layer.children.length) > 8192) {
      figNote(receipts, layer.id, `transformModifiers=${visibleMods.length}(budget)`)
      continue
    }
    const [a, b, c, d, tx, ty] = layer.transform
    const toParentPivot = (pt: { x: number; y: number }) => ({
      x: a * pt.x + c * pt.y + tx,
      y: b * pt.x + d * pt.y + ty,
    })
    const toParentDelta = (pt: { x: number; y: number }) => ({
      x: a * pt.x + c * pt.y,
      y: b * pt.x + d * pt.y,
    })
    const parentRepeat = (spec: RepeatTransform): RepeatTransform | undefined => {
      const pivot = toParentPivot(spec.pivot)
      const translation = toParentDelta(spec.translation)
      if (![pivot.x, pivot.y, translation.x, translation.y].every(v => Number.isFinite(v) && Math.abs(v) <= 1e7)) return undefined
      return { ...spec, pivot, translation }
    }
    const singleChild = layer.children.length === 1 && !firstChild.mask && firstChild.kind !== 'slice' && !firstChild.repeat
    if (mapped.length === 1) {
      if (singleChild) {
        firstChild.repeat = mapped[0]
        repeatExpandedEstimate += factor
      } else {
        const lifted = parentRepeat(mapped[0])
        if (lifted && !layer.repeat) {
          layer.repeat = lifted
          repeatExpandedEstimate += factor * layer.children.length
        } else {
          figNote(receipts, layer.id, `transformModifiers=${visibleMods.length}`)
        }
      }
    } else if (mapped.length === 2 && singleChild && !layer.repeat) {
      const outer = parentRepeat(mapped[1])
      if (outer) {
        firstChild.repeat = mapped[0]
        layer.repeat = outer
        repeatExpandedEstimate += factor
      } else {
        figNote(receipts, layer.id, `transformModifiers=${visibleMods.length}`)
      }
    } else {
      figNote(receipts, layer.id, `transformModifiers=${visibleMods.length}`)
    }
  }
  let bakedBrushCount = 0
  for (const [key, record] of records) {
    if (!record.strokeBrushGuid) continue
    const layer = doc.nodes[ids.get(key)!]
    if (!layer?.strokes.length) continue
    const paints = layer.strokes.map(stroke => stroke.paint)
    layer.strokes = []
    const label = `FIG 笔刷图层「${layer.name}」`
    const entries = record.strokeGeometry
    let outline: DesignNode['vectorGeometry']
    if (Array.isArray(entries) && entries.length && entries.every(entry => (entry.styleID ?? 0) === 0)) {
      try { outline = figBakedGeometry(entries, readCommands) }
      catch (error) { warnings.add(`${label}轮廓未能解码：${error instanceof Error ? error.message : error}`) }
    }
    const vectorLeaf = layer.kind === 'vector' && !layer.children.length && !record.inheritFillStyleID
    const plainContainer = container(layer) && (!layer.layout || layer.layout.mode === 'none')
    if (!outline?.fill.length || !(vectorLeaf || plainContainer) || layer.clip || layer.mask && layer.maskType === 'outline') {
      figNote(receipts, layer.id, `strokeBrushGuid=${guid(record.strokeBrushGuid)}; outline unavailable`)
      warnings.add(`${label}的笔刷外观无法保留，其他图层和该图层的原有填充已导入`)
      continue
    }
    // The baked outline is already an area. Applying stroke width to it
    // would draw a second stroke. Keep the source layer's opacity, effects
    // and order, and separate the two geometries when it also has a fill.
    if (vectorLeaf && !layer.fills.length) {
      layer.fills = paints
      layer.vectorGeometry = outline
      delete layer.network
    } else {
      if (vectorLeaf) {
        const fill = node('vector', 0, 0, layer.width, layer.height)
        fill.name = '原有填充'
        fill.fills = layer.fills
        fill.strokes = []
        fill.network = layer.network
        fill.vectorGeometry = layer.vectorGeometry
        layer.kind = 'group'
        layer.fills = []
        delete layer.network
        delete layer.vectorGeometry
        doc.nodes[fill.id] = fill
        layer.children.push(fill.id)
      }
      const child = node('vector', 0, 0, layer.width, layer.height)
      child.name = '笔刷轮廓'
      child.fills = paints
      child.strokes = []
      child.vectorGeometry = outline
      doc.nodes[child.id] = child
      layer.children.push(child.id)
    }
    figNote(receipts, layer.id, `strokeBrushGuid=${guid(record.strokeBrushGuid)}; baked outline`)
    bakedBrushCount += 1
  }
  if (bakedBrushCount > 0) {
    warnings.add(`FIG 笔刷图层已按原文件轮廓导入（共 ${bakedBrushCount} 处，可编辑矢量外形）`)
  }
  if (!doc.pages.length) throw new Error('FIG 文件没有可导入页面')
  const instanceTextLayouts = importFigComponents(doc, records, ids, toPaint, strokesOf, warnings, receipts, effectsOf)
  // #1343: a normalized objectBoundingBox mask can carry a zero matrix.
  // Rust decides which containers may be rewritten. Positive singular layers stay invalid.
  let hasSingularCandidate = false
  for (const layer of Object.values(doc.nodes)) {
    const source = sourceGeom.get(layer.id)
    if (source && mayBeSingular(source.transform) && !layer.instance && !layer.booleanOperation && !layer.component) {
      hasSingularCandidate = true
      break
    }
  }
  if (hasSingularCandidate) {
    const parentOf = new Map<string, string>()
    for (const parent of [...Object.values(doc.nodes), ...doc.pages]) {
      for (const child of parent.children) parentOf.set(child, parent.id)
    }
    const followingOf = (id: string) => {
      const parentId = parentOf.get(id)
      const parent = parentId ? (doc.nodes[parentId] ?? pageById.get(parentId)) : undefined
      const children = parent?.children ?? []
      const index = children.indexOf(id)
      if (index < 0) return []
      return children.slice(index + 1).flatMap(childId => {
        const child = doc.nodes[childId]
        const source = sourceGeom.get(childId)
        if (!child || !source) return []
        return [{ mask: child.mask === true, visible: child.visible !== false, width: source.width, height: source.height, transform: source.transform }]
      })
    }
    const singularFix = (layer: DesignNode, parentAdmitted: boolean) => {
      const source = sourceGeom.get(layer.id)
      if (!source || !mayBeSingular(source.transform) || layer.instance || layer.booleanOperation || layer.component) return null
      const parentId = parentOf.get(layer.id) ?? ''
      const parent = doc.nodes[parentId]
      const parentSource = sourceGeom.get(parentId)
      const emptyOutline = layer.maskType === 'outline' && (parent?.kind === 'group' || parent?.kind === 'frame') &&
        parentSource?.width === 0 && parentSource.height === 0
      return JSON.parse(fig_singular_container_json(JSON.stringify({
        kind: layer.kind, mask: layer.mask === true, width: source.width, height: source.height,
        childCount: layer.children.length, name: layer.name, transform: source.transform,
        parentAdmittedUnitMask: parentAdmitted, emptyOutline,
        following: parentAdmitted || emptyOutline ? [] : followingOf(layer.id),
      }))) as { transform: Matrix; note: string; warning: string; role: string; emptyMask?: boolean } | null
    }
    const applySingular = (layer: DesignNode, parentAdmitted: boolean) => {
      const decision = singularFix(layer, parentAdmitted)
      if (!decision) return null
      layer.transform = decision.transform
      if (decision.emptyMask) {
        layer.maskType = 'alpha'
        layer.opacity = 0
      }
      figNote(receipts, layer.id, decision.note)
      warnings.add(decision.warning)
      return decision.role
    }
    const admittedMasks = new Set<string>()
    const fixed = new Set<string>()
    for (const layer of Object.values(doc.nodes)) {
      const role = applySingular(layer, false)
      if (!role) continue
      fixed.add(layer.id)
      if (role === 'unit-mask') admittedMasks.add(layer.id)
    }
    if (admittedMasks.size) {
      for (const layer of Object.values(doc.nodes)) {
        const parent = parentOf.get(layer.id)
        if (!fixed.has(layer.id) && parent && admittedMasks.has(parent)) applySingular(layer, true)
      }
    }
  }
  // A FIG mask owns its following siblings through the next visible mask.
  // Identity groups preserve the imported IDs and local coordinates.
  for (const parent of [...Object.values(doc.nodes), ...doc.pages]) {
    const children = parent.children
    if (!children.length) continue
    let hasVisibleMask = false
    for (let i = 0; i < children.length; i++) {
      const child = doc.nodes[children[i]]
      if (child?.mask && child.visible) { hasVisibleMask = true; break }
    }
    if (!hasVisibleMask) continue
    const masks = fig_mask_suffixes(Uint8Array.from(children, id => Number(!!doc.nodes[id]?.mask && doc.nodes[id].visible)))
    const page = !('kind' in parent)
    if (!masks.length || !page && masks.length === 1 && masks[0] === 0) continue
    if ('kind' in parent && (parent.booleanOperation || parent.layout && parent.layout.mode !== 'none')) {
      warnings.add('FIG 自动布局或布尔结构中的非首位或多重蒙版尚需核对，原始顺序已保留')
      continue
    }
    const scopedChildren = children.slice(0, masks[masks.length - 1])
    for (let index = masks.length - 1; index >= 0; index--) {
      const end = masks[index - 1] ?? children.length
      const group = node('group', 0, 0, 'width' in parent ? parent.width : 1, 'height' in parent ? parent.height : 1)
      group.name = 'Mask group'
      group.blend = 'pass-through'
      group.fills = []
      group.strokes = []
      group.effects = []
      group.clip = false
      group.children = children.slice(masks[index], end)
      doc.nodes[group.id] = group
      scopedChildren.push(group.id)
    }
    parent.children = scopedChildren
  }
  assertFigStructure(doc)
  const prototypeImport = importFigPrototype(records, ids, doc, receipts)
  parkFigReceipts(doc, receipts)
  let archiveName: string | undefined
  if (files['meta.json'] && files['meta.json'].byteLength <= 64 * 1024) {
    try {
      const candidate = JSON.parse(new TextDecoder().decode(files['meta.json']))?.file_name
      if (typeof candidate === 'string' && candidate.trim() && candidate.length <= 200 && new TextDecoder().decode(new TextEncoder().encode(candidate)) === candidate) archiveName = candidate
    } catch { /* Older archives may omit optional display metadata. */ }
  }
  applyFigDocumentSemantics(doc, records, ids, guid, { toPaint, effectsOf, strokesOf, fallbackName: archiveName ?? name }, warnings)
  importFigVariableNodes(doc, records, ids)
  storeFigVariables(doc, data)
  importFigAnnotations(doc, records, ids)
  const unhandledProps = new Set<string>()
  for (const record of records.values()) {
    for (const def of record.componentPropDefs || []) {
      if (def?.isDeleted || def?.type === 'VARIANT' || def?.type === 'BOOL' || def?.type === 'TEXT' || def?.type === 'INSTANCE_SWAP' || def?.type === 'SLOT') continue
      if (!def?.type && def?.parentPropDefId) continue
      unhandledProps.add(String(def?.type || 'unknown'))
    }
  }
  if (unhandledProps.size)
    warnings.add(`FIG 组件属性 ${[...unhandledProps].join(', ')} 尚不能执行；变体、布尔、文本和实例交换已导入`)
  if (prototypeImport.status === 'unplayable')
    warnings.add('原型交互已保留为来源数据，尚不能直接播放')
  else if (prototypeImport.status === 'partial')
    warnings.add('部分原型交互已保留为来源数据，尚不能直接播放')
  for (const note of prototypeImport.notes) warnings.add(note)
  const nodeList = Object.values(doc.nodes)
  let hasGlassOrTexture = false
  let hasVarModes = false
  let hasArcOrCorner = false
  let hasAdjustOrNoise = false
  let hasTile = false
  let hasVectorGeometry = false
  let hasFilledFaces = false
  let hasTextCase = false
  let hasRunSpacing = false
  let hasLayoutGridOrOverflow = false
  for (let i = 0; i < nodeList.length; i++) {
    const n = nodeList[i]
    if (!hasGlassOrTexture && n.effects.some(e => e.glass || e.texture)) hasGlassOrTexture = true
    if (!hasVarModes && (
      (n.variableModes && Object.keys(n.variableModes).length > 0) ||
      (n.instance?.overrides && Object.values(n.instance.overrides).some(fields => !!fields && Object.hasOwn(fields, 'variableModes')))
    )) hasVarModes = true
    if (!hasArcOrCorner && (n.arc || n.cornerRadius)) hasArcOrCorner = true
    if (!hasAdjustOrNoise && (n.fills.some(p => p.adjust) || n.strokes.some(s => s.paint.adjust) || n.effects.some(e => e.noise)))
      hasAdjustOrNoise = true
    if (!hasTile && (n.fills.some(p => p.tile) || n.strokes.some(s => s.paint.tile))) hasTile = true
    if (n.vectorGeometry) hasVectorGeometry = true
    if (n.network?.filledFaces !== undefined) hasFilledFaces = true
    if (!hasTextCase && ((n.textStyle?.textCase && n.textStyle.textCase !== 'original') || n.textRuns?.some(r => r.textCase !== undefined)))
      hasTextCase = true
    if (!hasRunSpacing && n.textRuns?.some(r => r.letterSpacing !== undefined || r.lineHeight !== undefined))
      hasRunSpacing = true
    if (!hasLayoutGridOrOverflow && (n.layoutGrids?.length || n.prototypeOverflow !== undefined))
      hasLayoutGridOrOverflow = true
  }
  doc.schemaVersion = hasGlassOrTexture ? 5 : 4
  if (hasVarModes) doc.schemaVersion = Math.max(6, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasArcOrCorner) doc.schemaVersion = Math.max(7, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasAdjustOrNoise) doc.schemaVersion = Math.max(13, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasTile) doc.schemaVersion = Math.max(14, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasVectorGeometry) doc.schemaVersion = 16
  else if (hasFilledFaces) doc.schemaVersion = Math.max(10, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasTextCase) doc.schemaVersion = Math.max(15, doc.schemaVersion) as typeof doc.schemaVersion
  if (nodeList.some(n => n.repeat !== undefined || n.dynamicStroke !== undefined ||
      (n.component?.slots !== undefined && Object.keys(n.component.slots).length > 0)))
    doc.schemaVersion = Math.max(15, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasRunSpacing) doc.schemaVersion = Math.max(21, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasStrokeMarkers(doc) || hasLayerExports(doc)) doc.schemaVersion = Math.max(8, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasLayoutGridOrOverflow) doc.schemaVersion = Math.max(12, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasLocalTools(doc)) doc.schemaVersion = Math.max(10, doc.schemaVersion) as typeof doc.schemaVersion
  if (doc.pages.some(page => page.guides?.length) || nodeList.some(n => n.guides?.length)) doc.schemaVersion = Math.max(11, doc.schemaVersion) as typeof doc.schemaVersion
  if (Object.values(doc.designSystem?.styles || {}).some(style => style.strokes?.length || style.effects?.length))
    doc.schemaVersion = Math.max(12, doc.schemaVersion) as typeof doc.schemaVersion
  if (Object.values(doc.designSystem?.styles || {}).some(style => style.kind === 'text' && style.value && typeof style.value === 'object' && 'textCase' in style.value && style.value.textCase && style.value.textCase !== 'original'))
    doc.schemaVersion = Math.max(15, doc.schemaVersion) as typeof doc.schemaVersion
  if (Object.values(doc.designSystem?.variables || {}).some(variable => variable.kind === 'timing' || variable.kind === 'easing'))
    doc.schemaVersion = Math.max(36, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasSchema20Features(doc, nodeList)) doc.schemaVersion = Math.max(20, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasSchema33Features(doc)) doc.schemaVersion = Math.max(33, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasSchema37Features(doc)) doc.schemaVersion = Math.max(37, doc.schemaVersion) as typeof doc.schemaVersion
  if (nodeList.some(n => n.fixedToViewport)) doc.schemaVersion = Math.max(PROTOTYPE_FIXED_SCHEMA, doc.schemaVersion) as typeof doc.schemaVersion
  if (nodeList.some(n => n.stickyScroll !== undefined)) doc.schemaVersion = Math.max(39, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasSchema38Features(doc)) doc.schemaVersion = Math.max(INDIVIDUAL_STROKE_SCHEMA, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasGradientBlur(doc)) doc.schemaVersion = Math.max(9, doc.schemaVersion) as typeof doc.schemaVersion
  if (reverseZ.size && doc.schemaVersion < 31) doc.schemaVersion = 31
  if (nodeList.some(n => n.layout?.bordersAffectLayout) && doc.schemaVersion < 30)
    doc.schemaVersion = Math.max(30, doc.schemaVersion) as typeof doc.schemaVersion
  if (doc.prototype?.flows?.length) doc.schemaVersion = Math.max(doc.schemaVersion, PROTOTYPE_FLOW_SCHEMA) as typeof doc.schemaVersion
  if (hasExtendedPrototypeTriggers(doc)) doc.schemaVersion = Math.max(doc.schemaVersion, PROTOTYPE_TRIGGER_SCHEMA) as typeof doc.schemaVersion
  if (nodeList.some(n => n.spatial)) {
    const shared = nodeList.some(n => n.spatial?.preserve3d)
    doc.schemaVersion = Math.max(shared ? 25 : 24, doc.schemaVersion) as typeof doc.schemaVersion
  }
  retainFigTextBoxes(doc)
  return { document: doc, backend: 'typescript-fig', instanceTextLayouts, ...warnings.result() }
}

function importFigAnnotations(doc: DesignDocument, records: Map<string, any>, ids: Map<string, string>) {
  const categories: AnnotationCategory[] = []
  const categoryById = new Map<string, AnnotationCategory>()
  for (const record of records.values()) {
    if (record.type !== 'DOCUMENT' || !Array.isArray(record.annotationCategories)) continue
    for (const item of record.annotationCategories) {
      if (!item || typeof item !== 'object') continue
      const id = typeof item.id === 'string' && item.id && item.id.length <= 128 ? item.id : undefined
      const label = typeof item.label === 'string' && item.label.trim() && item.label.length <= 200 ? item.label : undefined
      const color = typeof item.color === 'string' && item.color.trim() && item.color.length <= 64 ? item.color : '#9747ff'
      if (!id || !label || categoryById.has(id) || categories.length >= 200) continue
      const cat: AnnotationCategory = { id, label, color }
      categoryById.set(id, cat)
      categories.push(cat)
    }
  }
  if (categories.length) {
    doc.designSystem ??= emptySystem()
    doc.designSystem.annotationCategories = categories
  }

  const nodeToPage = new Map<string, string>()
  for (const page of doc.pages) {
    const stack = [...page.children]
    while (stack.length) {
      const nid = stack.pop()!
      if (nodeToPage.has(nid)) continue
      nodeToPage.set(nid, page.id)
      const n = doc.nodes[nid]
      if (n) for (const child of n.children) stack.push(child)
    }
  }
  const pageIds = new Set(doc.pages.map(p => p.id))
  const reviews: LocalReview[] = doc.reviews ? [...doc.reviews] : []

  for (const [figId, record] of records.entries()) {
    const mapped = ids.get(figId)
    if (!mapped) continue
    let pageId: string | undefined
    let nodeId: string | undefined
    if (nodeToPage.has(mapped)) {
      pageId = nodeToPage.get(mapped)
      nodeId = mapped
    } else if (pageIds.has(mapped)) {
      pageId = mapped
    } else {
      continue
    }
    if (!pageId) continue
    const rawEntries: any[] = []
    if (Array.isArray(record.annotations)) rawEntries.push(...record.annotations)
    if (record.annotation !== undefined && record.annotation !== null) rawEntries.push(record.annotation)
    for (const entry of rawEntries) {
      if (reviews.length >= 2000) break
      const rawText = typeof entry === 'string'
        ? entry
        : typeof entry?.labelMarkdown === 'string' && entry.labelMarkdown.trim()
          ? entry.labelMarkdown
          : typeof entry?.label === 'string' && entry.label.trim()
            ? entry.label
            : typeof entry?.text === 'string' && entry.text.trim()
              ? entry.text
              : typeof entry?.characters === 'string' && entry.characters.trim()
                ? entry.characters
                : undefined
      if (!rawText || !rawText.trim()) continue
      const text = rawText.trim().slice(0, 10000)
      let category: AnnotationCategory | undefined
      if (typeof entry?.categoryId === 'string' && categoryById.has(entry.categoryId)) {
        category = categoryById.get(entry.categoryId)
      } else if (entry?.category && typeof entry.category === 'object') {
        const cid = typeof entry.category.id === 'string' && entry.category.id && entry.category.id.length <= 128 ? entry.category.id : 'imported'
        const clabel = typeof entry.category.label === 'string' && entry.category.label.trim() && entry.category.label.length <= 200 ? entry.category.label : undefined
        const ccolor = typeof entry.category.color === 'string' && entry.category.color.trim() && entry.category.color.length <= 64 ? entry.category.color : '#9747ff'
        if (clabel) category = { id: cid, label: clabel, color: ccolor }
      }
      const properties = Array.isArray(entry?.properties)
        ? entry.properties
            .map((p: any) => typeof p === 'string' ? p.trim() : typeof p?.type === 'string' ? p.type.trim() : '')
            .filter((p: string) => p.length > 0 && p.length <= 128)
            .slice(0, 64)
        : []
      reviews.push({
        id: uid(),
        pageId,
        position: { x: 0, y: 0 },
        ...(nodeId ? { nodeId } : {}),
        kind: 'annotation',
        resolved: entry?.resolved === true,
        messages: [{ id: uid(), author: 'Imported', text, createdAt: 0 }],
        ...(category ? { category } : {}),
        ...(properties.length ? { properties } : {}),
      })
    }
  }
  if (reviews.length) doc.reviews = reviews
}

/** Font resolution may replace resource IDs before the imported document is
 * adopted. Capture the reference again after that import-only substitution. */
export function retainFigTextBoxes(doc: DesignDocument) {
  const layouts: Record<string, object> = {}
  const previous = doc.designSystem?.sketchContainers?.textSourceLayouts as
    Record<string, { instances?: object }> | undefined
  for (const node of Object.values(doc.nodes)) {
    const inherited = previous?.[node.id]
    if (node.instance && inherited?.instances) layouts[node.id] = inherited
    if (node.kind !== 'text' || (node.sizing?.width !== 'hug' && node.sizing?.height !== 'hug')) continue
    const { text, fontSize, textStyle, textRuns = [], sizing, width, height, transform } = node
    layouts[node.id] = { format: 'fig', signature: { text, fontSize, textStyle, textRuns, sizing }, width, height, transform }
  }
  if (!Object.keys(layouts).length) return
  const system = doc.designSystem ??= emptySystem()
  const metadata = system.sketchContainers ??= {}
  metadata.textSourceLayouts = layouts
}
