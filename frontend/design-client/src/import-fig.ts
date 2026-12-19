import { decode_fig_network_json, decode_fig_network_stroke_json, decode_fig_rounded_network_json, decode_fig_fill_commands_json, fig_boolean_outline_key_json, network_geometry_json, fig_mask_suffixes, fig_stroke_caps_json, fig_progressive_background_json, fig_singular_container_json, fig_spatial_json } from './generated/design-kernel/design_kernel'
import { assertImportInputBytes } from './import-input-policy'
import { fig_weight_slots_json } from './generated/design-kernel/design_kernel'
import { figArchive, figArchiveBudget, inflateFigDeflate, isFigCanvasHeader } from './import-fig-archive'
import { assertFigSourceLayerCount } from './import-fig-limits'
export { figArchive } from './import-fig-archive'
import { decompressFigZstd, isFigZstdStream } from './import-fig-zstd'
import { boundedImportWarnings } from './import-warnings'
import { ByteBuffer, decodeBinarySchema, type Definition, type Schema } from 'kiwi-schema'
import {
  blank,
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
  hasSchema18Features, hasSchema20Features,
  hasSchema21Features,
  hasSchema27Features,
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
  type CornerStyle,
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
import type { ImportedDesign, UnsupportedFeatureDiagnostic } from './import-svg'
import { emptySystem } from './design-system'
import { shareImportedRasters } from './raster-assets'
import { applyFigTextLayout, figTextCase, hasFigAutomaticLineHeight, importFigTextExtras, importFigTextLists, importFigTextRuns, type FigInstanceTextLayout } from './import-fig-text'
import { applyFigFacet, assertFigStructure, figNodeKind, figNote, figPreserveRaw, importFigPrototype, isFigShaderPaint, parkFigReceipts, type FigReceipts } from './import-fig-nodes'
import { defaultColorSettings } from './color'
import { figImageAdjust, figImageTile, markFigImagePlaceholder, UnreadableFigImage, validateFigImageBytes } from './import-fig-image'
import { importFigComponents } from './import-fig-components'
import { figArcData, figBlendMode, figExportSettings, figLayoutGrids, figPrototypeOverflow } from './import-fig-properties'
import { applyFigDocumentSemantics, figGuides, importFigVariableNodes, includeFigRecord, storeFigVariables, type FigPaintSlots } from './import-fig-document'
import { inverse } from './commands/affine'
import type { RepeatTransform } from './repeat-transforms'
import { validateVectorBrush, type VectorBrush } from './vector-brush'

const BYTE_ARRAY_LIMIT = 64 * 1024 * 1024
function collector(limit = BYTE_ARRAY_LIMIT) {
  const chunks: Uint8Array[] = []
  let size = 0
  return {
    push: (x: Uint8Array) => {
      size += x.length
      if (size > limit) throw new Error('导入解压数据超限')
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
function looksLikeZlibHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 6) return false
  const cmf = bytes[0]
  const flg = bytes[1]
  return (cmf & 0x0f) === 8 && (cmf >> 4) <= 7 && ((cmf << 8) | flg) % 31 === 0 && (flg & 0x20) === 0
}
function adler32(bytes: Uint8Array): number {
  let a = 1
  let b = 0
  const MOD = 65521
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % MOD
    b = (b + a) % MOD
  }
  return ((b << 16) | a) >>> 0
}
function inflate(bytes: Uint8Array, limit = figArchiveBudget().kiwiData) {
  if (isFigZstdStream(bytes)) {
    return decompressFigZstd(bytes, limit)
  }
  const c = collector(limit)
  try {
    inflateFigDeflate(bytes, limit, c.push)
    return c.bytes()
  } catch (rawErr) {
    if (!looksLikeZlibHeader(bytes)) throw rawErr
    const zc = collector(limit)
    inflateFigDeflate(bytes.subarray(2, bytes.length - 4), limit, zc.push)
    const out = zc.bytes()
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const expected = view.getUint32(bytes.length - 4, false)
    if (adler32(out) !== expected) throw new Error('FIG zlib 校验和错误')
    return out
  }
}
function preflightSchemaDefinitionCount(schema: Uint8Array) {
  let value = 0
  let shift = 0
  for (let i = 0; i < 5; i++) {
    if (i >= schema.length) throw new Error('FIG schema 截断')
    const byte = schema[i]
    value |= (byte & 0x7f) << shift
    if ((byte & 0x80) === 0) {
      if ((value >>> 0) > 4096) throw new Error('FIG schema 过大')
      return
    }
    shift += 7
  }
  throw new Error('FIG schema 过大')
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
  const enumFields = new Map<Definition, Map<number, string>>()
  const bb = new ByteBuffer(bytes)
  const cursor = bb as unknown as { _index: number }
  if (!Number.isInteger(cursor._index)) throw new Error('FIG 解码游标不可用')
  const utf8Decoder = new TextDecoder('utf-8', { fatal: true })
  const readStrictString = (): string => {
    const start = cursor._index
    let end = start
    while (end < bytes.length && bytes[end] !== 0) end++
    if (end >= bytes.length) throw new Error('FIG 字符串缺少结束符')
    if (end - start > BYTE_ARRAY_LIMIT) throw new Error('FIG 字符串过大')
    cursor._index = end + 1
    try {
      return utf8Decoder.decode(bytes.subarray(start, end))
    } catch {
      throw new Error('FIG 字符串包含无效 UTF-8 编码')
    }
  }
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
        return readStrictString()
      case 'uint64':
        return bb.readVarUint64().toString()
      case 'int64':
        return bb.readVarInt64().toString()
    }
    const d = defs.get(type)
    if (!d) throw new Error(`未知 FIG 类型 ${type}`)
    if (d.kind === 'ENUM') {
      const value = bb.readVarUint()
      let names = enumFields.get(d)
      if (!names) {
        names = new Map(d.fields.map((f) => [f.value, f.name]))
        enumFields.set(d, names)
      }
      return names.get(value) ?? value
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
  if (!canvas || canvas.length < 20 || !isFigCanvasHeader(canvas.subarray(0, 8)))
    throw new Error('不支持的 FIG 文件头')
  const view = new DataView(canvas.buffer, canvas.byteOffset, canvas.byteLength)
  let offset = 12
  const parts: Uint8Array[] = []
  while (offset < canvas.length) {
    if (parts.length >= 16) throw new Error('FIG 分段过多')
    if (offset + 4 > canvas.length) throw new Error('FIG 分段长度缺失')
    const length = view.getUint32(offset, true)
    offset += 4
    if (!length || offset + length > canvas.length) throw new Error('FIG 分段长度无效')
    parts.push(canvas.subarray(offset, offset + length))
    offset += length
  }
  if (parts.length < 2 || offset !== canvas.length) throw new Error('FIG 分段不完整')
  const schema = inflate(parts[0], 4 * 1024 * 1024)
  preflightSchemaDefinitionCount(schema)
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

function vectorBlob(bytes: Uint8Array, sx: number, sy: number, warnings: {add(message:string):unknown},record:any, readGeometry: ReadGeometry): Pick<DesignNode,'network'|'vectorGeometry'> & { strokeCap?: string; startStrokeCap?: string; endStrokeCap?: string; strokeJoin?: string; cornersApplied?: boolean } {
  const rounded=record.cornerRadius>0||record.vectorData?.styleOverrideTable!==undefined
  const encoded = rounded
    ? decode_fig_rounded_network_json(bytes, sx, sy, record.cornerRadius ?? 0, record.cornerSmoothing ?? 0, JSON.stringify(record.vectorData?.styleOverrideTable ?? null))
    : readGeometry(`network/${record.vectorData.vectorNetworkBlob}/${sx}/${sy}`, () => decode_fig_network_json(bytes, sx, sy))
  const decoded=JSON.parse(encoded) as Pick<DesignNode,'network'|'vectorGeometry'>&{vertexStyles:number[];regionStyles:number[];cornersApplied?:boolean;strokeCap?:string;startStrokeCap?:string;endStrokeCap?:string;strokeJoin?:string;curveModes?:Record<string,'straight'|'mirrored'|'asymmetric'|'independent'>}
  if(rounded&&!decoded.cornersApplied)warnings.add('FIG 矢量圆角包含尚不支持的轮廓、平滑或样式覆盖；源样式需要核对')
  if(decoded.vertexStyles.some(id=>id!==0)||decoded.regionStyles.some(id=>id!==0))warnings.add('FIG 矢量包含独立顶点或区域样式；几何与区域引用已保留，样式覆盖需要核对')
  if (decoded.curveModes && Object.keys(decoded.curveModes).length) {
    if (decoded.network) decoded.network = { ...decoded.network, curveModes: decoded.curveModes }
    else if (decoded.vectorGeometry?.cornerSource?.network) {
      decoded.vectorGeometry = {
        ...decoded.vectorGeometry,
        cornerSource: {
          ...decoded.vectorGeometry.cornerSource,
          network: { ...decoded.vectorGeometry.cornerSource.network, curveModes: decoded.curveModes },
        },
      }
    }
  }
  return {
    ...(decoded.network?{network:decoded.network}:{}),
    ...(decoded.vectorGeometry?{vectorGeometry:decoded.vectorGeometry}:{}),
    ...(decoded.strokeCap?{strokeCap:decoded.strokeCap as string}:{}),
    ...(decoded.startStrokeCap?{startStrokeCap:decoded.startStrokeCap as string}:{}),
    ...(decoded.endStrokeCap?{endStrokeCap:decoded.endStrokeCap as string}:{}),
    ...(decoded.strokeJoin?{strokeJoin:decoded.strokeJoin as string}:{}),
    ...(decoded.cornersApplied !== undefined ? { cornersApplied: decoded.cornersApplied } : {}),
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
  const stackSelfAlign = { ...align, STRETCH: 'stretch', AUTO: null } as const
  // Legacy stackCounterAlign is the older spelling of stackChildAlignSelf
  // (the layer's own alignment inside its parent), not a container counter
  // axis value. Validate it when the layer has an active layout so unsupported
  // tokens still fail closed even when its parent is not a stack.
  if (hasLayout && r.stackCounterAlign !== undefined) {
    choice('stackCounterAlign', stackSelfAlign, null)
  }
  // Older layout generations have different sizing/alignment contracts. Do not
  // apply a modern interpretation to a non-default legacy value.
  let gridFixedHeight = false
  if (hasLayout) {
    for (const [field, neutral] of Object.entries({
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
      if (r.stackCounterAlignContent === 'SPACE_BETWEEN') {
        note?.('dormant stackCounterAlignContent=SPACE_BETWEEN ignored on non-wrap stack')
      } else {
        unsupported('stackCounterAlignContent', r.stackCounterAlignContent)
      }
    }
    if (!['frame', 'group', 'section'].includes(n.kind)) unsupported('stackMode', r.stackMode)
    const legacyPad = distance('stackPadding', 0)
    const horizontal = distance('stackHorizontalPadding', legacyPad),
      vertical = distance('stackVerticalPadding', legacyPad),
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
    const bordersTakeSpace = r.bordersTakeSpace !== undefined ? r.bordersTakeSpace : r.strokesIncludedInLayout
    if (bordersTakeSpace !== undefined) {
      if (typeof bordersTakeSpace !== 'boolean') {
        unsupported(r.bordersTakeSpace !== undefined ? 'bordersTakeSpace' : 'strokesIncludedInLayout', bordersTakeSpace)
      }
      if (bordersTakeSpace && n.layout) n.layout.bordersAffectLayout = true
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
      selfField =
        r.stackChildAlignSelf !== undefined ? 'stackChildAlignSelf' : 'stackCounterAlign',
      self = choice(selfField, stackSelfAlign, null)
    if (typeof grow === 'number' && Number.isFinite(grow) && grow > 1) {
      note?.(`stackChildPrimaryGrow=${grow} mapped to equal fill`)
      sizing[parentMode === 'HORIZONTAL' ? 'width' : 'height'] = 'fill'
      if (self === 'stretch') sizing[parentMode === 'HORIZONTAL' ? 'height' : 'width'] = 'fill'
      sizing.alignSelf = self
      hasSizing = true
    } else if (grow !== 0 && grow !== 1) unsupported('stackChildPrimaryGrow', grow)
    else if (grow || self !== null) {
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
function figStrokeAlign(align: unknown, note?: (message: string) => void): Stroke['align'] {
  switch (align ?? 'CENTER') {
    case 'INSIDE': return 'inside'
    case 'OUTSIDE': return 'outside'
    case 'CENTER': return 'center'
    case 'OFFSET':
      note?.('strokeAlign=OFFSET approximated as center')
      return 'center'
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
export function figStrokeCap(cap: unknown, warnings: { add(message: string): unknown }): { cap: Stroke['cap']; endMarker?: Stroke['endMarker'] } {
  switch (cap ?? 'NONE') {
    case 'NONE':
    case 'BUTT':
      return { cap: 'butt' }
    case 'ROUND':
      return { cap: 'round' }
    case 'SQUARE':
      return { cap: 'square' }
    case 'ARROW_LINES':
    case 'LINE_ARROW':
      return { cap: 'butt', endMarker: 'arrow' }
    // Figma's equilateral arrow is the filled triangle, not the open chevron.
    case 'ARROW_EQUILATERAL':
      return { cap: 'butt', endMarker: 'triangle' }
    case 'TRIANGLE_FILLED':
    case 'TRIANGLE_ARROW':
    case 'TRIANGLE_OPEN':
    case 'REVERSED_TRIANGLE':
      return { cap: 'butt', endMarker: 'triangle' }
    case 'DIAMOND_FILLED':
    case 'DIAMOND_OPEN':
    case 'DIAMOND_EMPTY':
      return { cap: 'butt', endMarker: 'diamond' }
    case 'CIRCLE_FILLED':
    case 'CIRCLE_OPEN':
    case 'CIRCLE_EMPTY':
      return { cap: 'butt', endMarker: 'circle' }
    case 'SQUARE_FILLED':
    case 'SQUARE_OPEN':
      return { cap: 'butt', endMarker: 'square' }
    case 'BAR':
    case 'LINE_BAR':
      return { cap: 'butt', endMarker: 'bar' }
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
  if (record.type !== 'VECTOR' || !Array.isArray(entries) || entries.length < 2) return
  const hasMixedWindings = entries.some(entry => figRegionRule(entry) === 'evenodd') &&
    entries.some(entry => entry.windingRule === 'NONZERO')
  const styleIds = entries.map(entry => entry.styleID ?? 0)
  const table = Array.isArray(record.vectorData?.styleOverrideTable) ? record.vectorData.styleOverrideTable : []
  const hasMultiRegionStyles = new Set(styleIds).size > 1 && styleIds.some((sid: number) =>
    sid !== 0 && table.some((def: any) => def?.styleID === sid && Array.isArray(def.fillPaints)))
  if (!hasMixedWindings && !hasMultiRegionStyles) return
  if (layer.mask || record.strokeBrushGuid) {
    if (hasMixedWindings) throw new Error('FIG 混合填充区域需要普通矢量图层')
    return
  }
  const source = record.vectorData
  if (!Number.isInteger(source?.vectorNetworkBlob)) {
    if (hasMixedWindings) throw new Error('FIG 混合填充区域缺少矢量原始网络')
    return
  }
  const scale = (size: number, normalized: number) => {
    const ratio = size / normalized
    return Number.isFinite(ratio) && ratio > 0 ? ratio : 1
  }
  const decoded = JSON.parse(decode_fig_network_stroke_json(
    getBlob(source.vectorNetworkBlob),
    scale(layer.width, source.normalizedSize?.x),
    scale(layer.height, source.normalizedSize?.y),
  )) as { vectorGeometry?: DesignNode['vectorGeometry']; regionStyles: number[]; regionWindings: string[] }
  if (!decoded.vectorGeometry || decoded.regionStyles.length !== entries.length) {
    if (hasMixedWindings) throw new Error('FIG 混合填充未覆盖所有原始区域')
    return
  }
  let commands = 0
  const children = entries.map((entry, index) => {
    const style = entry.styleID ?? 0
    const geometry = figBakedGeometry([entry], readCommands)
    if (decoded.regionStyles[index] !== style || decoded.regionWindings[index] !== geometry.fillRule) {
      throw new Error('FIG 混合填充与源区域不符')
    }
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
  // Host-owned archive marker, not document content. Futureox writes Auto as
  // PERCENT 100 (authored 100% is RAW 1.0), so its own files need no measured
  // native derived-text cache to restore the Auto flag.
  const futureoxArchive = (() => {
    const meta = files['meta.json']
    if (!meta || meta.byteLength > 64 * 1024) return false
    try { return JSON.parse(new TextDecoder().decode(meta))?.generator === 'futureox-design' } catch { return false }
  })()
  // Source line boxes a Futureox archive retained per node guid key. FIG has
  // no Sketch line box, so without this the same numbers re-import as a Figma
  // pixel line box and move the first baseline.
  const retainedLineBoxes = (() => {
    const out = new Map<string, 'nearest-point' | 'sketch-font-leading' | 'sketch-fixed-advance'>()
    const meta = files['meta.json']
    if (!futureoxArchive || !meta) return out
    try {
      const raw = JSON.parse(new TextDecoder().decode(meta))?.futureox_text_line_box_baselines
      if (!raw || typeof raw !== 'object') return out
      for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, 512)) {
        if (typeof key !== 'string' || key.length > 40 || !key.includes(':')) continue
        if (value === 'nearest-point' || value === 'sketch-font-leading' || value === 'sketch-fixed-advance') {
          out.set(key, value)
        }
      }
    } catch { /* An unreadable retention map keeps the derived line box. */ }
    return out
  })()
  assertFigSourceLayerCount(source.length)
  const capEntries: [string, Stroke['cap'], StrokeMarker][] = JSON.parse(fig_stroke_caps_json())
  const strokeCaps = new Map(capEntries.map(([name, cap, marker]) => [name, { cap, marker }]))
  const records = new Map<string, any>()
  const removedIds = new Set<string>()
  for (const n of source) {
    const id = guid(n.guid)
    if (n.phase === 'REMOVED') {
      records.delete(id)
      removedIds.add(id)
    } else {
      removedIds.delete(id)
      records.set(id, { ...records.get(id), ...n })
    }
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
    for (const profile of [record.documentColorProfile, record.colorProfile]) {
      if (profile === undefined) continue
      if (p3) {
        if (profile === 'SRGB' || profile === 'LEGACY') {
          warnings.add(`FIG DISPLAY_P3 文档包含 ${profile} 节点，已按文档色域导入`)
        } else if (profile !== 'DISPLAY_P3') {
          throw new Error(`FIG 色域 ${profile} 暂不能无损导入；请保留原文件，或从 Figma 导出明确转换为 sRGB 的副本`)
        }
      } else if (!['LEGACY', 'SRGB'].includes(profile)) {
        throw new Error(`FIG 色域 ${profile} 暂不能无损导入；请保留原文件，或从 Figma 导出明确转换为 sRGB 的副本`)
      }
    }
    if (record.interpolationColorSpace !== undefined &&
        !['DEFAULT', 'SRGB', 'OKLCH', 'OKLAB', 'HSL', 'SRGB_LINEAR'].includes(record.interpolationColorSpace))
      throw new Error(`FIG 插值色彩空间 ${record.interpolationColorSpace} 暂不能无损导入；原文件未修改`)
  }
  const ids = new Map([...records.keys()].map((id) => [id, uid()])),
    blobs = data.blobs || [],
    reverseZ = new Set<string>()
  const receipts: FigReceipts = new Map()
  const paintSlots: FigPaintSlots = new Map()
  const sourceGeom = new Map<string, { width: number; height: number; transform: Matrix }>()
  // Detect nodes whose ancestor chain reaches a REMOVED / internalOnly / non-layer record
  // so orphaned subtrees are cleanly skipped instead of rejecting the entire document (#2817).
  const isOrphanedByExcludedAncestor = (startKey: string): boolean => {
    let cur = guid(records.get(startKey)?.parentIndex?.guid)
    const seenAnc = new Set<string>([startKey])
    for (let depth = 0; cur && depth < 64; depth++) {
      if (seenAnc.has(cur)) return false
      seenAnc.add(cur)
      if (removedIds.has(cur)) return true
      const rec = records.get(cur)
      if (!rec) return false
      if (rec.type === 'DOCUMENT' || rec.type === 'CANVAS') return false
      if (rec.internalOnly || !includeFigRecord(rec, records, guid)) return true
      cur = guid(rec.parentIndex?.guid)
    }
    return false
  }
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
  const imageCache = new WeakMap<Uint8Array, { uri: string; width: number; height: number }>()
  const imageIndex = new Map<string, Uint8Array>()
  for (const [entryPath, payload] of Object.entries(files)) {
    const lower = entryPath.toLowerCase()
    if (!lower.startsWith('images/')) continue
    const rest = lower.slice(7)
    if (!imageIndex.has(lower)) imageIndex.set(lower, payload)
    if (!imageIndex.has(rest)) imageIndex.set(rest, payload)
    const stripped = rest.replace(/\.(png|jpe?g|webp|gif|tiff?)$/, '')
    if (stripped !== rest) {
      if (!imageIndex.has(`images/${stripped}`)) imageIndex.set(`images/${stripped}`, payload)
      if (!imageIndex.has(stripped)) imageIndex.set(stripped, payload)
    }
  }
  const findImageBytes = (img: any): Uint8Array | undefined => {
    if (!img || typeof img !== 'object') return undefined
    if (img.bytes instanceof Uint8Array && img.bytes.length) return img.bytes
    if (img.hash) {
      const hash = Array.from(img.hash, (v: any) => Number(v).toString(16).padStart(2, '0')).join('').toLowerCase()
      if (hash) {
        const hit = files[`images/${hash}`] ?? imageIndex.get(hash) ?? imageIndex.get(`images/${hash}`)
        if (hit) return hit
      }
    }
    for (const refKey of ['dataRef', 'bytesRef'] as const) {
      const ref = img[refKey]
      if (typeof ref === 'string' && ref) {
        const norm = ref.replace(/^\.\//, '').toLowerCase()
        const hit = files[ref] ?? files[norm] ?? imageIndex.get(norm) ?? imageIndex.get(`images/${norm}`)
        if (hit) return hit
      }
    }
    if (img.dataBlob !== undefined) return getBlob(img.dataBlob)
    return undefined
  }
  const imageRotationTransform = (rotDeg: number, nodeSize: [number, number] | undefined, fit: Paint['fit'], imgW: number, imgH: number): Matrix | undefined => {
    const theta = (rotDeg * Math.PI) / 180
    const sin = Math.sin(theta)
    const cos = Math.cos(theta)
    let invUv: Matrix
    if (nodeSize && nodeSize[0] > 0 && nodeSize[1] > 0 && fit !== 'stretch' && imgW > 0 && imgH > 0) {
      const [nw, nh] = nodeSize
      const rw = Math.max(1e-6, imgW * Math.abs(cos) + imgH * Math.abs(sin))
      const rh = Math.max(1e-6, imgW * Math.abs(sin) + imgH * Math.abs(cos))
      const ratio = fit === 'contain' ? Math.min(nw / rw, nh / rh) : Math.max(nw / rw, nh / rh)
      const m00 = (cos * nw) / (ratio * imgW)
      const m01 = (sin * nh) / (ratio * imgW)
      const m10 = (-sin * nw) / (ratio * imgH)
      const m11 = (cos * nh) / (ratio * imgH)
      const m02 = 0.5 - 0.5 * m00 - 0.5 * m01
      const m12 = 0.5 - 0.5 * m10 - 0.5 * m11
      invUv = [m00, m10, m01, m11, m02, m12]
    } else {
      invUv = [cos, -sin, sin, cos, 0.5 - 0.5 * cos - 0.5 * sin, 0.5 + 0.5 * sin - 0.5 * cos]
    }
    if (mayBeSingular(invUv)) return undefined
    const inv = inverse(invUv)
    return inv.every(v => Number.isFinite(v) && Math.abs(v) <= 1e7) && !mayBeSingular(inv) ? inv : undefined
  }
  const patternRepresentativeFill = (sourceKey: string, depth = 0): any | undefined => {
    if (depth > 8) return undefined
    const rec = records.get(sourceKey)
    if (!rec) return undefined
    const paints = Array.isArray(rec.fillPaints) && rec.fillPaints.length ? rec.fillPaints : rec.backgroundPaints
    if (Array.isArray(paints)) {
      const vis = paints.find((item: any) => item && item.visible !== false && item.type !== 'PATTERN')
      if (vis) return vis
    }
    for (const [k, child] of records) {
      if (guid(child.parentIndex?.guid) === sourceKey) {
        const hit = patternRepresentativeFill(k, depth + 1)
        if (hit) return hit
      }
    }
    return undefined
  }
  const toPaint = (p: any, note?: (message: string) => void, nodeIdForRetain?: string, nodeSize?: [number, number]): Paint | undefined => {
    let colorInterpolation: Paint['colorInterpolation'] | undefined
    if (p.interpolationColorSpace !== undefined && p.interpolationColorSpace !== 'DEFAULT' && p.interpolationColorSpace !== 'SRGB') {
      if (p.interpolationColorSpace === 'OKLCH') colorInterpolation = 'oklch'
      else if (p.interpolationColorSpace === 'OKLAB') colorInterpolation = 'oklab'
      else if (p.interpolationColorSpace === 'HSL' || p.interpolationColorSpace === 'SRGB_LINEAR') {
        note?.(`interpolationColorSpace=${p.interpolationColorSpace}`)
        warnings.add(`FIG 渐变插值色彩空间 ${p.interpolationColorSpace} 已按默认空间近似导入`)
      } else {
        throw new Error(`FIG 渐变插值色彩空间 ${p.interpolationColorSpace} 暂不能无损导入；原文件未修改`)
      }
    }
    if (isFigShaderPaint(p)) {
      note?.('unsupported_feature:figma_shader_fill')
      return undefined
    }
    if (p.type === 'PATTERN' || p.type === 'VIDEO' || p.type === 'EMOJI' || p.type === 'NOISE' || p.type === 'CUSTOM') {
      if (nodeIdForRetain) {
        const current = receipts.get(nodeIdForRetain) ?? {}
        const list: unknown[] = current.figRetainedPaints ? JSON.parse(current.figRetainedPaints) : []
        list.push(p)
        figPreserveRaw(receipts, nodeIdForRetain, 'figRetainedPaints', list)
      }
      if (p.type === 'PATTERN' && (p.sourceNodeId || p.sourceNodeID)) {
        const sourceKey = guid(p.sourceNodeId ?? p.sourceNodeID)
        const mappedSourceId = ids.get(sourceKey)
        if (mappedSourceId) {
          const tileScale = typeof p.scale === 'number' && Number.isFinite(p.scale) && p.scale >= 0.01 && p.scale <= 100
            ? p.scale
            : (typeof p.tileScale === 'number' && Number.isFinite(p.tileScale) && p.tileScale >= 0.01 && p.tileScale <= 100 ? p.tileScale : 1)
          const tile = figImageTile({
            imageScaleMode: 'TILE',
            scale: tileScale,
            rotation: p.rotation ?? 0,
            patternTileType: p.patternTileType ?? 'RECTANGULAR',
            ...(p.patternSpacing !== undefined ? { patternSpacing: p.patternSpacing } : {}),
            ...(p.spacing !== undefined ? { spacing: p.spacing } : {}),
            ...(p.horizontalAlignment !== undefined ? { horizontalAlignment: p.horizontalAlignment } : {}),
            ...(p.verticalAlignment !== undefined ? { verticalAlignment: p.verticalAlignment } : {}),
          })
          const mappedPatternBlend = figBlendMode(p.blendMode)
          return {
            ...paint('#ffffff', 'pattern'),
            sourceNodeId: mappedSourceId,
            tile,
            opacity: typeof p.opacity === 'number' && Number.isFinite(p.opacity) ? Math.max(0, Math.min(1, p.opacity)) : 1,
            visible: p.visible !== false,
            blend: (mappedPatternBlend && mappedPatternBlend !== 'pass-through' ? mappedPatternBlend : 'normal') as Paint['blend'],
          }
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
    const result: Paint = {
      ...paint(rgb(p.color, colorSpace), kind),
      opacity: (p.opacity ?? 1) * (p.type === 'SOLID' ? (p.color?.a ?? 1) : 1),
      visible: p.visible !== false,
      blend: (mappedPaintBlend && mappedPaintBlend !== 'pass-through' ? mappedPaintBlend : 'normal') as Paint['blend'],
      ...(colorInterpolation ? { colorInterpolation } : {}),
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
      const bytes = findImageBytes(p.image) ?? findImageBytes(p.animatedImage)
      let cached = bytes ? imageCache.get(bytes) : undefined
      if (bytes && cached === undefined) {
        try {
          const validated = validateFigImageBytes(bytes, p3)
          cached = {
            uri: `data:${validated.mime};base64,${bytesData(bytes)}`,
            width: validated.width,
            height: validated.height,
          }
          imageCache.set(bytes, cached)
        } catch (error) {
          if (!(error instanceof UnreadableFigImage)) throw error
        }
      }
      if (!cached) {
        if (p.visible === false || (typeof p.opacity === 'number' && p.opacity <= 0)) {
          note?.('missing invisible image fill')
          warnings.add(bytes
            ? 'FIG 隐藏图片填充的数据无法解码，已跳过该隐藏填充'
            : 'FIG 隐藏图片填充缺少图片资源，已跳过该隐藏填充')
          return undefined
        }
        const meta = p.image && typeof p.image === 'object' ? p.image : p.animatedImage
        const rawName = meta && typeof meta === 'object' ? meta.name : undefined
        const label = (typeof rawName === 'string' ? rawName.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80) : '') || '未命名图片'
        warnings.add(bytes
          ? `FIG 图片「${label}」无法解码，已用占位填充代替`
          : `FIG 图片「${label}」缺少图片资源，已用占位填充代替`)
        // A missing or corrupt embedded image must not reject the document:
        // keep the layer visible with a neutral placeholder and report which
        // image could not be used. The source archive is never modified.
        const placeholder: Paint = {
          ...paint('#e5e7eb', 'solid'),
          opacity: result.opacity,
          visible: result.visible,
          blend: result.blend,
        }
        markFigImagePlaceholder(placeholder)
        return placeholder
      }
      result.image = cached.uri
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
      if (p.imageScaleMode !== 'TILE') {
        let appliedTransform = false
        if (p.transform) {
          const m = matrix(p.transform)
          if (mayBeSingular(m)) {
            if (p.imageScaleMode === 'CROP' || p.imageScaleMode === 'STRETCH') {
              note?.('singular image crop transform')
              return undefined
            }
          } else {
            const inv = inverse(m)
            const validInv = inv.every(v => Number.isFinite(v) && Math.abs(v) <= 1e7) && !mayBeSingular(inv)
            if (!validInv) {
              if (p.imageScaleMode === 'CROP' || p.imageScaleMode === 'STRETCH') {
                note?.('singular image crop transform')
                return undefined
              }
            } else {
              const isIdentity = inv[0] === 1 && inv[1] === 0 && inv[2] === 0 && inv[3] === 1 && inv[4] === 0 && inv[5] === 0
              if (p.imageScaleMode === 'CROP' || !isIdentity) {
                result.transform = inv
                appliedTransform = true
              }
            }
          }
        }
        if (!appliedTransform && typeof p.rotation === 'number' && Number.isFinite(p.rotation) && Math.abs(p.rotation % 360) > 1e-6) {
          const rot = imageRotationTransform(p.rotation, nodeSize, result.fit, cached.width, cached.height)
          if (rot) result.transform = rot
        }
      }
    }
    return result
  }
  const clampBorderWeight = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(10000, value)) : 0
  const parseFigDash = (raw: unknown, note?: (message: string) => void): string => {
    const dash: unknown = raw ?? []
    if (!Array.isArray(dash) || dash.some((value) => !Number.isFinite(value) || value < 0))
      throw new Error('FIG 虚线参数暂不能无损表达；原文件未修改')
    if (dash.length > 0 && dash.every((value) => value === 0)) {
      note?.('zero dashPattern')
      warnings.add('FIG 全零虚线参数已按实线导入')
    }
    const normalizedDash = dash.map((value: number) =>
      value > 0 && value < 1e-6 ? (value >= 5e-7 ? 1e-6 : 0) : value,
    )
    return normalizedDash.every((value) => value === 0) ? '' : normalizedDash.join(' ')
  }
  const parseFigDashOffset = (raw: unknown, note?: (message: string) => void): number | undefined => {
    if (raw === undefined) return undefined
    if (typeof raw === 'number' && Number.isFinite(raw) && Math.abs(raw) <= 1e7) {
      return raw === 0 ? undefined : raw
    }
    note?.(`dashOffset=${JSON.stringify(raw)}`)
    return undefined
  }
  const hasPositiveAspectRatio = (raw: unknown): boolean => {
    if (!raw || typeof raw !== 'object') return false
    const vec = (raw as { value?: unknown }).value ?? raw
    if (!vec || typeof vec !== 'object') return false
    const { x, y } = vec as { x?: unknown; y?: unknown }
    return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) && x > 0 && y > 0
  }
  const parseCutCornerStyle = (name: unknown): CornerStyle | null | undefined => {
    if (name === 'ROUNDED') return null
    if (name === 'ANGLED') return 'angled'
    if (name === 'INSIDE_SQUARE') return 'inside-square'
    if (name === 'INSIDE_ARC') return 'inside-arc'
    return undefined
  }
  const restoreFigCutCorners = (target: DesignNode, cut: any) => {
    if (!cut || typeof cut !== 'object' || cut.sourceKind !== 'RECTANGLE') return
    if (!Array.isArray(cut.radii) || cut.radii.length !== 4) return
    const radii: [number, number, number, number] = [0, 0, 0, 0]
    for (let i = 0; i < 4; i++) {
      const value = cut.radii[i]
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e7) return
      radii[i] = value
    }
    let smoothing = 0
    if (cut.smoothing !== undefined) {
      if (typeof cut.smoothing !== 'number' || !Number.isFinite(cut.smoothing) || cut.smoothing < 0 || cut.smoothing > 1) return
      smoothing = cut.smoothing
    }
    let uniformStyle: CornerStyle | undefined
    let perCornerStyles: [CornerStyle | null, CornerStyle | null, CornerStyle | null, CornerStyle | null] | undefined
    if (Array.isArray(cut.cornerStyles) && cut.cornerStyles.length === 4) {
      const parsed: Array<CornerStyle | null> = []
      for (let i = 0; i < 4; i++) {
        const mapped = parseCutCornerStyle(cut.cornerStyles[i])
        if (mapped === undefined) return
        parsed.push(mapped)
      }
      if (parsed.some(item => item !== null)) {
        perCornerStyles = parsed as [CornerStyle | null, CornerStyle | null, CornerStyle | null, CornerStyle | null]
      }
    } else if (cut.uniformStyle !== undefined) {
      const mapped = parseCutCornerStyle(cut.uniformStyle)
      if (mapped === undefined) return
      if (mapped !== null) uniformStyle = mapped
    } else {
      return
    }
    target.kind = 'rectangle'
    target.radii = radii
    target.smoothing = smoothing
    if (perCornerStyles) {
      target.cornerStyles = perCornerStyles
      delete target.cornerStyle
    } else if (uniformStyle) {
      target.cornerStyle = uniformStyle
      delete target.cornerStyles
    }
    delete target.network
    delete target.vectorGeometry
  }
  const strokesOf = (record: any, note?: (message: string) => void, supportsIndividual = false, slotMap?: Array<number | undefined>, nodeSize?: [number, number]): Stroke[] => {
    const strokeDataEntries = Array.isArray(record.strokeData?.strokes) && record.strokeData.strokes.length > 0
      ? record.strokeData.strokes : undefined
    let strokeWidth = clampBorderWeight(record.strokeWeight ?? 1)
    if (record.borderStrokeWeightsIndependent && (record.strokePaints?.length || strokeDataEntries)) {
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
    if (strokeDataEntries) {
      const out: Stroke[] = []
      for (const entry of strokeDataEntries) {
        if (!entry || entry.isDeleted === true) continue
        const width = entry.strokeWeight === undefined ? strokeWidth : clampBorderWeight(entry.strokeWeight)
        const dashString = parseFigDash(entry.dashPattern ?? record.dashPattern, note)
        const dashOffset = parseFigDashOffset(entry.dashOffset ?? record.dashOffset, note)
        const mappedCap = figStrokeCap(entry.strokeCap ?? record.strokeCap, warnings)
        const rawMiter = entry.miterLimit !== undefined ? entry.miterLimit : record.miterLimit
        const miterLimit = rawMiter === undefined ? undefined : figMiterLimit(rawMiter)
        if (rawMiter !== undefined && miterLimit === undefined)
          note?.(`miterLimit=${JSON.stringify(rawMiter)}`)
        const align = figStrokeAlign(entry.strokeAlign ?? record.strokeAlign, note)
        const join = figStrokeJoin(entry.strokeJoin ?? record.strokeJoin)
        for (const p of (Array.isArray(entry.strokePaint) ? entry.strokePaint : [])) {
          const mapped = toPaint(p, note, undefined, nodeSize)
          if (mapped) {
            slotMap?.push(out.length)
            out.push({
              ...stroke(),
              paint: mapped,
              width,
              dash: dashString,
              ...(dashOffset !== undefined ? { dashOffset } : {}),
              align,
              cap: mappedCap.cap,
              join,
              ...(miterLimit !== undefined && miterLimit !== 4 ? { miterLimit } : {}),
              ...(mappedCap.endMarker ? { endMarker: mappedCap.endMarker } : {}),
            })
          } else {
            slotMap?.push(undefined)
          }
        }
      }
      return out
    }
    const dashString = parseFigDash(record.dashPattern, note)
    const dashOffset = parseFigDashOffset(record.dashOffset, note)
    const mappedCap = figStrokeCap(record.strokeCap, warnings)
    const miterLimit = record.miterLimit === undefined ? undefined : figMiterLimit(record.miterLimit)
    if (record.miterLimit !== undefined && miterLimit === undefined)
      note?.(`miterLimit=${JSON.stringify(record.miterLimit)}`)
    const out: Stroke[] = []
    for (const p of (record.strokePaints || [])) {
      const mapped = toPaint(p, note, undefined, nodeSize)
      if (mapped) {
        slotMap?.push(out.length)
        out.push({
          ...stroke(),
          paint: mapped,
          width: strokeWidth,
          dash: dashString,
          ...(dashOffset !== undefined ? { dashOffset } : {}),
          align: figStrokeAlign(record.strokeAlign, note),
          cap: mappedCap.cap,
          join: figStrokeJoin(record.strokeJoin),
          ...(miterLimit !== undefined && miterLimit !== 4 ? { miterLimit } : {}),
          ...(mappedCap.endMarker ? { endMarker: mappedCap.endMarker } : {}),
        })
      } else {
        slotMap?.push(undefined)
      }
    }
    return out
  }
  const effectsOf = (record: any, note?: (message: string) => void, size?: [number, number]): Effect[] => (record.effects || [])
    .flatMap((x: any) => {
    if (x?.type === 'REPEAT' || x?.type === 'SYMMETRY' || x?.type === 'CUSTOM') {
      note?.(`effectType=${x.type}`)
      warnings.add(`FIG 效果 ${x.type} 暂不能绘制，已跳过`)
      return []
    }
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
    return [{
      // The native archive carries the authored blur kind separately.
      // Keep foreign effects and FIG progressive blur on their normal path.
      ...effect(kind === 'blur' && x.futureoxEffectKind === 'gaussian-blur' && !progressive?.gradientBlur
        ? 'gaussian-blur' : kind),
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
    }]
  })
  doc.pages = []
  let skippedOrphans = 0
  for (const [key, r] of records) {
    if (!includeFigRecord(r, records, guid)) continue
    if (r.type !== 'CANVAS' && isOrphanedByExcludedAncestor(key)) {
      skippedOrphans++
      continue
    }
    if (r.type === 'CANVAS') {
      const id = ids.get(key)!
      const guides = figGuides(r, id)
      doc.pages.push({
        id,
        name: r.isPageDivider === true && !/^[\s\-–—_*=~·•]+$/.test(r.name ?? '')
          ? '---' : (r.name || '页面'),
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
    if (r.proportionsConstrained === true || (r.proportionsConstrained !== false && hasPositiveAspectRatio(r.targetAspectRatio))) {
      n.constrainProportions = true
    }
    n.opacity = typeof r.opacity === 'number' && Number.isFinite(r.opacity) ? Math.max(0, Math.min(1, r.opacity)) : 1
    const defaultBlend = kind === 'frame' || kind === 'group' || kind === 'section' ? 'pass-through' : 'normal'
    const mappedBlend = r.blendMode === undefined ? defaultBlend : figBlendMode(r.blendMode)
    if (mappedBlend) {
      n.blend = mappedBlend
    } else {
      n.blend = 'normal'
      figNote(receipts, n.id, `blendMode=${String(r.blendMode)}`)
      warnings.add(`FIG 混合模式 ${String(r.blendMode)} 暂不支持，已按正常模式导入`)
    }
    if ((kind === 'frame' || kind === 'section') &&
        (r.devStatus === 'READY' || r.devStatus === 'COMPLETED')) {
      n.devStatus = r.devStatus === 'COMPLETED' ? 'completed' : 'ready'
      if (doc.schemaVersion < 37) doc.schemaVersion = 37 as typeof doc.schemaVersion
    }
    n.mask = !!r.mask
    if (n.mask && r.maskType !== undefined && !['ALPHA', 'LUMINANCE', 'OUTLINE'].includes(r.maskType))
      throw new Error(`FIG 蒙版 ${r.maskType} 暂不支持；原文件未修改`)
    n.maskType = r.maskType === 'OUTLINE'
      ? 'outline'
      : r.maskType === 'LUMINANCE'
        ? 'luminance'
        : r.maskType === 'ALPHA'
          ? 'alpha'
          : r.maskIsOutline === true
            ? 'outline'
            : 'alpha'
    if (r.maskChain === 'BREAK' || r.maskChain === 'break') n.maskChain = 'break'
    n.clip = (kind === 'frame' || kind === 'section') && (typeof r.frameMaskDisabled === 'boolean' ? !r.frameMaskDisabled : r.clipsContent !== false)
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
      if (arc) {
        n.arc = arc
        if (r.cornerRadius != null) n.cornerRadius = clampRadius(r.cornerRadius)
      }
    }
    if (kind === 'star') n.innerRadius = r.starInnerScale ?? n.innerRadius
    const rawFills = Array.isArray(r.fillPaints) && r.fillPaints.length ? r.fillPaints : (r.backgroundPaints || [])
    const fillSlots: Array<number | undefined> = []
    n.fills = []
    for (const p of rawFills) {
      const mapped = toPaint(p, message => figNote(receipts, n.id, message), n.id, [n.width, n.height])
      if (mapped) {
        fillSlots.push(n.fills.length)
        n.fills.push(mapped)
      } else {
        fillSlots.push(undefined)
      }
    }
    const canHaveIndividualStrokes = supportsIndividualStrokes(n) && r.type !== 'BOOLEAN_OPERATION'
    const strokeSlots: Array<number | undefined> = []
    n.strokes = strokesOf(r, (message) => figNote(receipts, n.id, message), canHaveIndividualStrokes, strokeSlots, [n.width, n.height])
    if (fillSlots.length || strokeSlots.length) {
      paintSlots.set(n.id, { fills: fillSlots, strokes: strokeSlots })
    }
    if (canHaveIndividualStrokes && r.borderStrokeWeightsIndependent && (r.strokePaints?.length || r.strokeData?.strokes?.length)) {
      const baseWeight = clampBorderWeight(r.strokeWeight ?? 1)
      const borders: [number, number, number, number] = [
        r.borderTopWeight === undefined ? baseWeight : clampBorderWeight(r.borderTopWeight),
        r.borderRightWeight === undefined ? baseWeight : clampBorderWeight(r.borderRightWeight),
        r.borderBottomWeight === undefined ? baseWeight : clampBorderWeight(r.borderBottomWeight),
        r.borderLeftWeight === undefined ? baseWeight : clampBorderWeight(r.borderLeftWeight),
      ]
      if (!borders.every((value) => Math.abs(value - borders[0]) < 1e-9)) n.strokeWeights = borders
    }
    const independentRadii = r.rectangleCornerRadiiIndependent !== false
    const uniformRadius = clampRadius(r.cornerRadius ?? 0)
    n.radii = [
      independentRadii ? clampRadius(r.rectangleTopLeftCornerRadius ?? r.cornerRadius ?? 0) : uniformRadius,
      independentRadii ? clampRadius(r.rectangleTopRightCornerRadius ?? r.cornerRadius ?? 0) : uniformRadius,
      independentRadii ? clampRadius(r.rectangleBottomRightCornerRadius ?? r.cornerRadius ?? 0) : uniformRadius,
      independentRadii ? clampRadius(r.rectangleBottomLeftCornerRadius ?? r.cornerRadius ?? 0) : uniformRadius,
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
        if(piece.startStrokeCap || piece.endStrokeCap || piece.strokeCap || piece.strokeJoin){
          const startCap = piece.startStrokeCap ? figStrokeCap(piece.startStrokeCap, warnings) : undefined
          const endCap = piece.endStrokeCap ? figStrokeCap(piece.endStrokeCap, warnings) : undefined
          const singleCap = (!startCap && !endCap && piece.strokeCap) ? figStrokeCap(piece.strokeCap, warnings) : undefined
          const join = piece.strokeJoin ? figStrokeJoin(piece.strokeJoin) : undefined
          n.strokes = n.strokes.map(item => ({
            ...item,
            ...(singleCap ? { cap: singleCap.cap, ...(singleCap.endMarker ? { endMarker: singleCap.endMarker } : {}) } : {}),
            ...(startCap ? { ...(startCap.cap !== 'butt' ? { cap: startCap.cap } : {}), ...(startCap.endMarker ? { startMarker: startCap.endMarker } : {}) } : {}),
            ...(endCap ? { ...(endCap.cap !== 'butt' ? { cap: endCap.cap } : {}), ...(endCap.endMarker ? { endMarker: endCap.endMarker } : {}) } : {}),
            ...(join ? { join } : {}),
          }))
        }
        const {strokeCap: _strokeCap, startStrokeCap: _startStrokeCap, endStrokeCap: _endStrokeCap, strokeJoin: _strokeJoin, cornersApplied: _cornersApplied, ...geometry}=piece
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
    if (r.type === 'VECTOR' && r.futureoxCutCorners) {
      restoreFigCutCorners(n, r.futureoxCutCorners)
    }
    if (r.type === 'BRUSH') {
      figNote(receipts, n.id, `brushType=${r.brushType ?? 'unknown'}`)
      if (!n.vectorGeometry && !n.network) warnings.add(`FIG 笔刷预设「${n.name}」缺少可用轮廓`)
    }
    applyFigFacet(n, r, resolveLayer, receipts, warnings)
    if (r.type === 'CONNECTOR') {
      const startCap = r.connectorStartCap ? figStrokeCap(r.connectorStartCap, warnings) : undefined
      const endCap = r.connectorEndCap ? figStrokeCap(r.connectorEndCap, warnings) : undefined
      if (!n.strokes.length && (startCap?.endMarker || endCap?.endMarker || r.connectorStart || r.connectorEnd)) {
        n.strokes = [{
          ...stroke(),
          paint: paint('#242424'),
          width: clampBorderWeight(r.strokeWeight ?? 2) || 2,
          align: 'center',
          cap: 'butt',
          join: 'miter',
        }]
      }
      if (startCap || endCap) {
        n.strokes = n.strokes.map(item => ({
          ...item,
          ...(startCap?.endMarker ? { startMarker: startCap.endMarker } : {}),
          ...(endCap?.endMarker ? { endMarker: endCap.endMarker } : {}),
        }))
      }
    }
    const applyAuthoredText = (targetNode: DesignNode, rec: any, defaultAlign: 'start' | 'center' = 'start', defaultFontSize = 16) => {
      targetNode.text = rec.textData?.characters || ''
      targetNode.fontSize = Number.isFinite(rec.fontSize) && rec.fontSize >= 1 ? Math.min(4096, rec.fontSize) : defaultFontSize
      targetNode.textStyle = {
        ...defaultTextStyle(),
        wrap: rec.textAutoResize !== 'WIDTH_AND_HEIGHT',
        paragraphSpacing: rec.paragraphSpacing || 0,
        paragraphIndent: rec.paragraphIndent || 0,
        ...(Number.isFinite(rec.listSpacing) && rec.listSpacing >= 0 && rec.listSpacing <= 10000
          ? { listSpacing: rec.listSpacing } : {}),
        align:
          rec.textAlignHorizontal === 'CENTER'
            ? 'center'
            : rec.textAlignHorizontal === 'RIGHT'
              ? 'end'
              : rec.textAlignHorizontal === 'JUSTIFIED'
                ? 'justify'
                : rec.textAlignHorizontal === 'LEFT'
                  ? 'start'
                  : defaultAlign,
      }
      applyFigTextLayout(targetNode.textStyle, rec, warnings)
      const textCase = figTextCase(rec.textCase)
      if (textCase && textCase !== 'original') targetNode.textStyle.textCase = textCase
      else if (rec.textCase && !textCase) warnings.add(`文字大小写 ${rec.textCase} 尚需核对`)
      if (rec.lineHeight?.units === 'PIXELS' && Number.isFinite(rec.lineHeight.value)) {
        const pixels = rec.lineHeight.value
        if (pixels < .1 || pixels > 40960) figNote(receipts, targetNode.id, `lineHeight=${pixels}px`)
        else targetNode.textStyle.lineHeightPixels = pixels
        targetNode.textStyle.lineHeight = Math.max(.1, Math.min(10, pixels / targetNode.fontSize))
        targetNode.textStyle.lineBoxBaseline = 'figma-pixel-leading'
      }
      const lineUnits = rec.lineHeight?.units
      if ((lineUnits === 'PERCENT' || lineUnits === 'RAW') && Number.isFinite(rec.lineHeight.value)) {
        const percent = lineUnits === 'PERCENT'
        const ratio = percent ? rec.lineHeight.value / 100 : rec.lineHeight.value
        if (ratio < .1 || ratio > 10) figNote(receipts, targetNode.id, `lineHeight=${rec.lineHeight.value}${percent ? '%' : 'em'}`)
        targetNode.textStyle.lineHeight = Math.max(.1, Math.min(10, ratio))
        if (hasFigAutomaticLineHeight(rec, targetNode.fontSize, futureoxArchive)) {
          targetNode.textStyle.lineHeightAuto = true
          targetNode.textStyle.lineBoxBaseline = 'figma-font-metrics'
        } else {
          targetNode.textStyle.lineBoxBaseline = 'figma-pixel-leading'
        }
      }
      if (rec.letterSpacing?.units === 'PIXELS') targetNode.textStyle.letterSpacing = rec.letterSpacing.value
      if (rec.letterSpacing?.units === 'PERCENT') targetNode.textStyle.letterSpacing = rec.letterSpacing.value * targetNode.fontSize / 100
      const retainedLineBox = retainedLineBoxes.get(guid(rec.guid))
      if (retainedLineBox && targetNode.textStyle) targetNode.textStyle.lineBoxBaseline = retainedLineBox
      keepFonts(targetNode, rec, () => {
        importFigTextExtras(targetNode, rec, warnings)
        const listNotes: string[] = []
        importFigTextLists(targetNode, rec, { add(message) { listNotes.push(String(message)); warnings.add(message) } })
        for (const message of listNotes) figNote(receipts, targetNode.id, message)
      })
    }
    if (r.type === 'STICKY' || r.type === 'CODE_BLOCK' || r.type === 'SHAPE_WITH_TEXT') {
      if (r.type === 'CODE_BLOCK') {
        if (!n.fills.length) n.fills = [paint('#24292f')]
        n.clip = true
      }
      applyAuthoredText(n, r, r.type === 'SHAPE_WITH_TEXT' ? 'center' : 'start', r.type === 'CODE_BLOCK' ? 16 : 20)
      if (n.textStyle) n.textStyle.wrap = true
    }
    if (kind === 'text') {
      applyAuthoredText(n, r, 'start', 16)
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
      n.booleanOperation = futureoxArchive && operation === 'UNION' && r.futureoxCompoundNonzero === true
        ? 'compoundNonzero'
        : futureoxArchive && operation === 'XOR' && r.futureoxCompoundEvenodd === true
          ? 'compoundEvenodd' : operations[operation as keyof typeof operations]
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
    textNode.textStyle = parent.textStyle
      ? { ...parent.textStyle, wrap: true }
      : {
          ...defaultTextStyle(),
          wrap: true,
          align: r.type === 'SHAPE_WITH_TEXT' ? 'center' : 'start',
        }
    if (parent.textRuns?.length) textNode.textRuns = structuredClone(parent.textRuns)
    const authoredTextPaints = Array.isArray(r.textFillPaints)
      ? r.textFillPaints.flatMap((p: any) => { const m = toPaint(p); return m ? [m] : [] })
      : []
    if (authoredTextPaints.length) {
      textNode.fills = authoredTextPaints
    } else {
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
    }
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
  // Layout FigJam TABLE_CELL children using tableRowHeights, tableColumnWidths, and tableMergedCells (#2820).
  for (const [key, r] of ordered) {
    if (r.type !== 'TABLE') continue
    const tableId = ids.get(key)!
    const tableNode = doc.nodes[tableId]
    if (!tableNode || !tableNode.children.length) continue
    const readTracks = (field: string): Array<{ id: string; size: number }> => {
      const entries = r[field]?.entries
      if (!Array.isArray(entries)) return []
      return entries
        .map((e: any, idx: number) => ({
          id: typeof e?.id === 'string' ? e.id : guid(e?.id),
          pos: typeof e?.position === 'string' ? e.position : '',
          idx,
          size: typeof e?.size === 'number' && Number.isFinite(e.size) && e.size > 0 ? e.size : 40,
        }))
        .sort((a: any, b: any) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : a.idx - b.idx))
        .map((e: any) => ({ id: e.id, size: e.size }))
    }
    const rows = readTracks('tableRowHeights')
    const cols = readTracks('tableColumnWidths')
    if (!rows.length || !cols.length) continue
    const rowY: number[] = []
    let yAcc = 0
    for (const row of rows) { rowY.push(yAcc); yAcc += row.size }
    const colX: number[] = []
    let xAcc = 0
    for (const col of cols) { colX.push(xAcc); xAcc += col.size }
    const merges: Array<{ r0: number; c0: number; rs: number; cs: number }> = []
    if (Array.isArray(r.tableMergedCells)) {
      for (const m of r.tableMergedCells) {
        merges.push({
          r0: Number(m?.rowIndex ?? m?.row ?? 0) || 0,
          c0: Number(m?.columnIndex ?? m?.column ?? 0) || 0,
          rs: Math.max(1, Number(m?.rowSpan ?? 1) || 1),
          cs: Math.max(1, Number(m?.columnSpan ?? 1) || 1),
        })
      }
    }
    const reverseIds = new Map<string, string>()
    for (const [src, nid] of ids) reverseIds.set(nid, src)
    tableNode.children.forEach((cid, idx) => {
      const cellRec = records.get(reverseIds.get(cid) || '')
      const rIdx = typeof cellRec?.tableRowIndex === 'number'
        ? cellRec.tableRowIndex
        : (() => {
            const raw = cellRec?.rowID ?? cellRec?.tableRowID
            const keyStr = typeof raw === 'string' ? raw : guid(raw)
            const found = keyStr ? rows.findIndex(item => item.id === keyStr) : -1
            return found >= 0 ? found : Math.floor(idx / cols.length)
          })()
      const cIdx = typeof cellRec?.tableColumnIndex === 'number'
        ? cellRec.tableColumnIndex
        : (() => {
            const raw = cellRec?.columnID ?? cellRec?.tableColumnID
            const keyStr = typeof raw === 'string' ? raw : guid(raw)
            const found = keyStr ? cols.findIndex(item => item.id === keyStr) : -1
            return found >= 0 ? found : idx % cols.length
          })()
      if (rIdx < 0 || rIdx >= rows.length || cIdx < 0 || cIdx >= cols.length) return
      const merge = merges.find(m => m.r0 === rIdx && m.c0 === cIdx)
      const rowSpan = merge?.rs ?? 1
      const colSpan = merge?.cs ?? 1
      let cellW = 0
      for (let c = cIdx; c < Math.min(cols.length, cIdx + colSpan); c++) cellW += cols[c].size
      let cellH = 0
      for (let rr = rIdx; rr < Math.min(rows.length, rIdx + rowSpan); rr++) cellH += rows[rr].size
      const cell = doc.nodes[cid]
      if (cell) {
        cell.transform = [1, 0, 0, 1, colX[cIdx], rowY[rIdx]]
        cell.width = Math.max(0.01, cellW)
        cell.height = Math.max(0.01, cellH)
      }
    })
  }
  if (skippedOrphans > 0) {
    warnings.add(`FIG 跳过了 ${skippedOrphans} 个归属已删除或内部父节点的孤立图层`)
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
  const curvesToNetwork = (curves: NonNullable<DesignNode['vectorGeometry']>['fill'], fillRule: 'nonzero' | 'evenodd'): Network | undefined => {
    const vertices: Network['vertices'] = []
    const edges: Network['edges'] = []
    let startIdx: number | undefined
    let prevIdx: number | undefined
    const addV = (x: number, y: number) => {
      if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e7 || Math.abs(y) > 1e7) return undefined
      const id = String(vertices.length)
      vertices.push({ id, x, y })
      return vertices.length - 1
    }
    for (const c of curves) {
      if (vertices.length > 4096 || edges.length > 4096) return undefined
      if (c === 'close') {
        if (prevIdx !== undefined && startIdx !== undefined && prevIdx !== startIdx) {
          const p = vertices[prevIdx], s = vertices[startIdx]
          if (Math.hypot(p.x - s.x, p.y - s.y) > 1e-6) {
            edges.push({ id: String(edges.length), from: p.id, to: s.id })
          }
        }
        prevIdx = startIdx
      } else if ('move' in c) {
        const idx = addV(c.move[0], c.move[1])
        if (idx === undefined) return undefined
        startIdx = idx; prevIdx = idx
      } else if ('line' in c) {
        if (prevIdx === undefined) return undefined
        const idx = addV(c.line[0], c.line[1])
        if (idx === undefined) return undefined
        edges.push({ id: String(edges.length), from: vertices[prevIdx].id, to: vertices[idx].id })
        prevIdx = idx
      } else if ('quad' in c) {
        if (prevIdx === undefined) return undefined
        const p0 = vertices[prevIdx]
        const [qx, qy, x, y] = c.quad
        const idx = addV(x, y)
        if (idx === undefined) return undefined
        edges.push({
          id: String(edges.length), from: p0.id, to: vertices[idx].id,
          c1: { x: p0.x + (2 / 3) * (qx - p0.x), y: p0.y + (2 / 3) * (qy - p0.y) },
          c2: { x: x + (2 / 3) * (qx - x), y: y + (2 / 3) * (qy - y) },
        })
        prevIdx = idx
      } else if ('cubic' in c) {
        if (prevIdx === undefined) return undefined
        const [c1x, c1y, c2x, c2y, x, y] = c.cubic
        const idx = addV(x, y)
        if (idx === undefined) return undefined
        edges.push({
          id: String(edges.length), from: vertices[prevIdx].id, to: vertices[idx].id,
          c1: { x: c1x, y: c1y }, c2: { x: c2x, y: c2y },
        })
        prevIdx = idx
      }
    }
    return vertices.length >= 2 && edges.length >= 1 ? { vertices, edges, fillRule } : undefined
  }
  const tryParametricBrush = (layer: DesignNode, record: any): boolean => {
    const brushKey = guid(record.strokeBrushGuid)
    const brushRec = records.get(brushKey)
    const brushNode = doc.nodes[ids.get(brushKey) || '']
    if (!brushRec || !brushNode) return false
    const btype = brushRec.brushType
    if (btype !== 'STRETCH' && btype !== 'SCATTER') return false
    if (layer.strokes.length !== 1 || layer.children.length || layer.mask || layer.booleanOperation || record.inheritFillStyleID) return false
    const st = layer.strokes[0]
    if (!st.visible || st.width <= 0) return false
    const sourceNet = brushNode.network ?? (brushNode.vectorGeometry?.fill.length ? curvesToNetwork(brushNode.vectorGeometry.fill, brushNode.vectorGeometry.fillRule) : undefined)
    let guideNet = layer.network
    if (!guideNet && layer.vectorGeometry?.stroke?.length) guideNet = curvesToNetwork(layer.vectorGeometry.stroke, layer.vectorGeometry.fillRule)
    if (!guideNet && layer.kind === 'line') {
      guideNet = { vertices: [{ id: '0', x: 0, y: 0 }, { id: '1', x: layer.width, y: 0 }], edges: [{ id: '0', from: '0', to: '1' }], fillRule: 'nonzero' }
    }
    if (!sourceNet || !guideNet) return false
    const width = Math.max(0.001, Math.min(10000, st.width))
    const rawSeed = typeof record.strokeSeed === 'bigint' ? Number((record.strokeSeed ^ (record.strokeSeed >> 32n)) & 0xffffffffn) >>> 0
      : typeof record.strokeSeed === 'number' && Number.isFinite(record.strokeSeed) ? (Math.trunc(record.strokeSeed) >>> 0) : 1
    const orient = record.stretchStrokeSettings?.orientation ?? brushRec.stretchStrokeSettings?.orientation
    const direction = orient === 'REVERSE' ? 'backward' : orient === 'FORWARD' ? 'forward' : undefined
    let brush: VectorBrush
    if (btype === 'STRETCH') {
      brush = {
        source: structuredClone(sourceNet), mode: 'stretch', ...(direction ? { direction } : {}),
        width, spacing: 24, seed: rawSeed, rotation: 0, rotationVariance: 0, scaleVariance: 0, scatter: 0, followTangent: true,
      }
    } else {
      const s = record.scatterStrokeSettings ?? brushRec.scatterStrokeSettings ?? {}
      const rawGap = typeof s.gap === 'number' && Number.isFinite(s.gap) && s.gap > 0 ? s.gap : 0.5
      const wiggle = typeof s.wiggle === 'number' && Number.isFinite(s.wiggle) ? Math.max(0, s.wiggle) : 0
      const rot = typeof s.rotation === 'number' && Number.isFinite(s.rotation) ? Math.max(-Math.PI * 2, Math.min(Math.PI * 2, s.rotation * Math.PI / 180)) : 0
      const rotVar = typeof s.angularJitter === 'number' && Number.isFinite(s.angularJitter) ? Math.max(0, Math.min(Math.PI * 2, Math.abs(s.angularJitter) * Math.PI / 180)) : 0
      const scaleVar = typeof s.sizeJitter === 'number' && Number.isFinite(s.sizeJitter) ? Math.max(0, Math.min(0.99, s.sizeJitter)) : 0
      brush = {
        source: structuredClone(sourceNet), mode: 'scatter', ...(direction ? { direction } : {}),
        width, spacing: Math.max(0.001, Math.min(1e7, width * rawGap)), seed: rawSeed,
        rotation: rot, rotationVariance: rotVar, scaleVariance: scaleVar,
        scatter: Math.max(0, Math.min(10000, width * wiggle)), followTangent: true,
      }
    }
    try {
      const probe: DesignNode = { ...layer, kind: 'vector', network: guideNet, vectorGeometry: undefined, vectorBrush: brush }
      validateVectorBrush(probe)
    } catch { return false }
    const hiddenStroke = { ...st, visible: false }
    const brushPaint = structuredClone(st.paint)
    if (!layer.fills.length && ['vector', 'line', 'ellipse', 'rectangle', 'polygon', 'star'].includes(layer.kind)) {
      layer.kind = 'vector'
      layer.radii = [0, 0, 0, 0]
      layer.smoothing = 0
      delete layer.arc
      layer.cornerRadius = 0
      layer.fills = [brushPaint]
      layer.strokes = [hiddenStroke]
      layer.network = guideNet
      delete layer.vectorGeometry
      layer.vectorBrush = brush
      return true
    }
    const fill = node(layer.kind, 0, 0, layer.width, layer.height)
    fill.name = '原有填充'
    fill.radii = [...layer.radii]
    fill.smoothing = layer.smoothing
    if (layer.arc) fill.arc = layer.arc
    fill.points = layer.points
    fill.innerRadius = layer.innerRadius
    fill.cornerRadius = layer.cornerRadius
    fill.fills = layer.fills
    fill.strokes = []
    fill.network = layer.network
    fill.vectorGeometry = layer.vectorGeometry
    const strokeChild = node('vector', 0, 0, layer.width, layer.height)
    strokeChild.name = '笔刷轮廓'
    strokeChild.fills = [brushPaint]
    strokeChild.strokes = [hiddenStroke]
    strokeChild.network = guideNet
    strokeChild.vectorBrush = brush
    if (layer.dynamicStroke) { strokeChild.dynamicStroke = layer.dynamicStroke; delete layer.dynamicStroke }
    layer.kind = 'group'
    layer.fills = []
    layer.strokes = []
    layer.radii = [0, 0, 0, 0]
    layer.smoothing = 0
    delete layer.arc
    layer.cornerRadius = 0
    delete layer.network
    delete layer.vectorGeometry
    doc.nodes[fill.id] = fill
    doc.nodes[strokeChild.id] = strokeChild
    layer.children.push(fill.id, strokeChild.id)
    return true
  }
  const strokeOverridePaints = (styleId: number, defaults: Paint[], record: any, note?: (m: string) => void): Paint[] => {
    if (styleId === 0) return defaults
    const table = record.vectorData?.styleOverrideTable
    if (!Array.isArray(table)) return defaults
    const def = table.find((e: any) => e?.styleID === styleId)
    if (!def) return defaults
    for (const field of ['strokePaints', 'fillPaints'] as const) {
      if (Array.isArray(def[field]) && def[field].length) {
        const mapped = def[field].flatMap((p: any) => { const m = toPaint(p, note); return m ? [m] : [] })
        if (mapped.length) return mapped
      }
    }
    return defaults
  }
  let bakedBrushCount = 0
  for (const [key, record] of records) {
    if (!record.strokeBrushGuid) continue
    const layer = doc.nodes[ids.get(key)!]
    if (!layer?.strokes.length) continue
    if (tryParametricBrush(layer, record)) {
      figNote(receipts, layer.id, `strokeBrushGuid=${guid(record.strokeBrushGuid)}; parametric vectorBrush`)
      continue
    }
    const paints = layer.strokes.map(stroke => stroke.paint)
    layer.strokes = []
    const label = `FIG 笔刷图层「${layer.name}」`
    const entries = record.strokeGeometry
    const vectorLeaf = layer.kind === 'vector' && !layer.children.length && !record.inheritFillStyleID
    const isContainer = container(layer)
    if (!(vectorLeaf || isContainer) || (layer.mask && layer.maskType === 'outline')) {
      figNote(receipts, layer.id, `strokeBrushGuid=${guid(record.strokeBrushGuid)}; outline unavailable`)
      warnings.add(`${label}的笔刷外观无法保留，其他图层和该图层的原有填充已导入`)
      continue
    }
    const pieces: Array<{ outline: NonNullable<DesignNode['vectorGeometry']>; paints: Paint[] }> = []
    if (Array.isArray(entries) && entries.length) {
      const allZero = entries.every((entry: any) => (entry.styleID ?? 0) === 0)
      if (allZero) {
        try {
          const outline = figBakedGeometry(entries, readCommands)
          if (outline.fill.length) pieces.push({ outline, paints })
        } catch (error) { warnings.add(`${label}轮廓未能解码：${error instanceof Error ? error.message : error}`) }
      } else {
        for (const entry of entries) {
          try {
            const outline = figBakedGeometry([entry], readCommands)
            if (outline.fill.length) {
              pieces.push({ outline, paints: strokeOverridePaints(entry.styleID ?? 0, paints, record, m => figNote(receipts, layer.id, m)) })
            }
          } catch (error) { warnings.add(`${label}轮廓未能解码：${error instanceof Error ? error.message : error}`) }
        }
      }
    }
    if (!pieces.length) {
      figNote(receipts, layer.id, `strokeBrushGuid=${guid(record.strokeBrushGuid)}; outline unavailable`)
      warnings.add(`${label}的笔刷外观无法保留，其他图层和该图层的原有填充已导入`)
      continue
    }
    if (pieces.length === 1 && vectorLeaf && !layer.fills.length && !layer.clip) {
      layer.fills = pieces[0].paints
      layer.vectorGeometry = pieces[0].outline
      delete layer.network
      delete layer.dynamicStroke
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
        delete layer.dynamicStroke
        doc.nodes[fill.id] = fill
        layer.children.push(fill.id)
      }
      const hasLayoutMode = !!layer.layout && layer.layout.mode !== 'none'
      const placeOutside = isContainer && (layer.clip || hasLayoutMode) && !(layer.clip && record.strokeAlign === 'INSIDE' && !hasLayoutMode)
      for (const piece of pieces) {
        const child = node('vector', 0, 0, layer.width, layer.height)
        child.name = '笔刷轮廓'
        child.fills = piece.paints
        child.strokes = []
        child.vectorGeometry = piece.outline
        if (placeOutside) {
          child.transform = [...layer.transform]
          let attached = false
          for (const page of doc.pages) {
            const idx = page.children.indexOf(layer.id)
            if (idx >= 0) { page.children.splice(idx + 1, 0, child.id); attached = true; break }
          }
          if (!attached) {
            for (const parent of Object.values(doc.nodes)) {
              const idx = parent.children.indexOf(layer.id)
              if (idx >= 0) {
                if (parent.layout && parent.layout.mode !== 'none') child.sizing = { ...defaultSizing(), absolute: true }
                parent.children.splice(idx + 1, 0, child.id)
                break
              }
            }
          }
        } else {
          layer.children.push(child.id)
        }
        doc.nodes[child.id] = child
      }
    }
    figNote(receipts, layer.id, `strokeBrushGuid=${guid(record.strokeBrushGuid)}; baked outline`)
    bakedBrushCount += 1
  }
  if (bakedBrushCount > 0) {
    warnings.add(`FIG 笔刷图层已按原文件轮廓导入（共 ${bakedBrushCount} 处，可编辑矢量外形）`)
  }
  if (!doc.pages.length) throw new Error('FIG 文件没有可导入页面')
  const instanceTextLayouts = importFigComponents(doc, records, ids, toPaint, strokesOf, warnings, receipts, effectsOf, colorSpace)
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
  importFigVariableNodes(doc, records, ids, paintSlots)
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
  let hasSchema16VectorFeature = false
  let hasFilledFaces = false
  let hasTextCase = false
  let hasLayoutGridOrOverflow = false
  for (let i = 0; i < nodeList.length; i++) {
    const n = nodeList[i]
    if (!hasGlassOrTexture && n.effects.some(e => e.glass || e.texture)) hasGlassOrTexture = true
    if (!hasVarModes && (
      (n.variableModes && Object.keys(n.variableModes).length > 0) ||
      (n.instance?.overrides && Object.values(n.instance.overrides).some(fields => !!fields && Object.hasOwn(fields, 'variableModes')))
    )) hasVarModes = true
    if (!hasArcOrCorner && (n.arc || n.cornerRadius || n.constrainProportions)) hasArcOrCorner = true
    if (!hasAdjustOrNoise && (n.fills.some(p => p.adjust) || n.strokes.some(s => s.paint.adjust) || n.effects.some(e => e.noise)))
      hasAdjustOrNoise = true
    if (!hasTile && (n.fills.some(p => p.tile) || n.strokes.some(s => s.paint.tile))) hasTile = true
    if (n.vectorGeometry || n.booleanOperation === 'compoundNonzero' || n.booleanOperation === 'compoundEvenodd')
      hasSchema16VectorFeature = true
    if (n.network?.filledFaces !== undefined) hasFilledFaces = true
    if (!hasTextCase && ((n.textStyle?.textCase && n.textStyle.textCase !== 'original') || n.textRuns?.some(r => r.textCase !== undefined)))
      hasTextCase = true
    if (!hasLayoutGridOrOverflow && (n.layoutGrids?.length || n.prototypeOverflow !== undefined))
      hasLayoutGridOrOverflow = true
  }
  doc.schemaVersion = hasGlassOrTexture ? 5 : 4
  if (hasVarModes) doc.schemaVersion = Math.max(6, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasArcOrCorner) doc.schemaVersion = Math.max(7, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasAdjustOrNoise) doc.schemaVersion = Math.max(13, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasTile) doc.schemaVersion = Math.max(14, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasSchema16VectorFeature) doc.schemaVersion = 16
  else if (hasFilledFaces) doc.schemaVersion = Math.max(10, doc.schemaVersion) as typeof doc.schemaVersion
  if (nodeList.some(n => n.booleanOperation === 'compoundEvenodd'))
    doc.schemaVersion = Math.max(16, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasTextCase) doc.schemaVersion = Math.max(15, doc.schemaVersion) as typeof doc.schemaVersion
  if (nodeList.some(n => n.repeat !== undefined || n.dynamicStroke !== undefined || n.vectorBrush !== undefined ||
      (n.component?.slots !== undefined && Object.keys(n.component.slots).length > 0)))
    doc.schemaVersion = Math.max(15, doc.schemaVersion) as typeof doc.schemaVersion
  if (nodeList.some(n => (n.network?.curveModes !== undefined && Object.keys(n.network.curveModes).length > 0) ||
      (n.vectorGeometry?.cornerSource?.network?.curveModes !== undefined && Object.keys(n.vectorGeometry.cornerSource.network.curveModes).length > 0)))
    doc.schemaVersion = Math.max(28, doc.schemaVersion) as typeof doc.schemaVersion
  if (nodeList.some(n => n.fills.some(p => p.colorInterpolation === 'oklch' || p.colorInterpolation === 'oklab') ||
      n.strokes.some(s => s.paint.colorInterpolation === 'oklch' || s.paint.colorInterpolation === 'oklab')))
    doc.schemaVersion = Math.max(38, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasSchema21Features(doc, nodeList)) doc.schemaVersion = Math.max(21, doc.schemaVersion) as typeof doc.schemaVersion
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
  if (doc.schemaVersion < 18 && hasSchema18Features(doc)) doc.schemaVersion = 18
  if (hasSchema20Features(doc, nodeList)) doc.schemaVersion = Math.max(20, doc.schemaVersion) as typeof doc.schemaVersion
  if (hasSchema27Features(doc, nodeList)) doc.schemaVersion = Math.max(27, doc.schemaVersion) as typeof doc.schemaVersion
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
  if (prototypeImport.schemaFloor > doc.schemaVersion)
    doc.schemaVersion = prototypeImport.schemaFloor as typeof doc.schemaVersion
  retainFigTextBoxes(doc)
  if (futureoxArchive) {
    for (const [key, record] of records) {
      const node = doc.nodes[ids.get(key)!]
      if (!node) continue
      if (record.type === 'INSTANCE' && record.futureoxScaleSymbol === true && node.instance && node.kind === 'frame') {
        const system = doc.designSystem ??= emptySystem()
        const containers = system.sketchContainers ??= {}
        const metadata = (containers.nodeMetadata ??= {}) as Record<string, { bindings: Record<string, string> }>
        const info = metadata[node.id] ??= { bindings: {} }
        info.bindings.instanceOf = node.instance.componentId
        node.kind = 'group'
      }
      const w = record.futureoxFallbackWeight
      const line = typeof record.futureoxAutoLineHeight === 'string' && record.futureoxAutoLineHeight.length <= 32
        ? Number(record.futureoxAutoLineHeight) : NaN
      const style = node.textStyle
      if (record.type === 'TEXT' && node.kind === 'text' && style?.fontId === 'default' && style.lineHeightAuto &&
          Number.isFinite(w) && w >= 1 && w <= 1000 && Number.isFinite(line) && line > 0 && line <= 10 &&
          node.textRuns?.every(run => (!run.fontId || run.fontId === 'default') && (!run.weight || run.weight === style.weight))) {
        style.weight = w
        style.lineHeight = line
        delete style.lineBoxBaseline
        for (const run of node.textRuns) delete run.weight
      }
    }
  }
  shareImportedRasters(doc, emptySystem)
  const diagnostics = (doc.designSystem?.sketchContainers?.figDocument as { diagnostics?: UnsupportedFeatureDiagnostic[] } | undefined)?.diagnostics
  return {
    document: doc,
    backend: 'typescript-fig',
    instanceTextLayouts,
    ...warnings.result(),
    ...(diagnostics?.length ? { diagnostics } : {}),
  }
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
