import type { Editor } from './engine'
import { scene } from './geometry'
import { paint, uid, type DesignDocument, type DesignNode } from './model'

export type SketchDataKind = 'text' | 'json' | 'images'
export type SketchDataOrder = 'sequential' | 'random'

export type SketchDataset = {
  id: string
  name: string
  kind: SketchDataKind
  builtin?: boolean
  /** Plain string values for `text` or `images` (`data:image/...;base64,...`). */
  items: string[]
  /** Structured object rows when `kind === 'json'` holds object records. */
  records?: Record<string, string>[]
  /** Available field keys across `records`. */
  fields?: string[]
}

export type SketchNodeDataBinding = {
  datasetId: string
  order: SketchDataOrder
  field?: string
  cursor: number
}

export const SKETCH_DATA_EXTENSION_KEY = 'org.futureox/sketch-data' as const
const MAX_TEXT_FILE_BYTES = 4 * 1024 * 1024
const MAX_IMAGE_FILE_BYTES = 8 * 1024 * 1024
const MAX_DATASET_RECORDS = 5000
const MAX_IMAGE_COUNT = 128
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const crc32Table = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = crc32Table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function adler32(bytes: Uint8Array): number {
  let a = 1
  let b = 0
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521
    b = (b + a) % 65521
  }
  return ((b << 16) | a) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, data.length, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
  return out
}

function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(bin)
}

/** Generate a valid 8x8 two-tone avatar PNG data URL completely offline without Canvas/network. */
export function makeSolidAvatarPngDataUrl(primary: [number, number, number], accent: [number, number, number]): string {
  const w = 8
  const h = 8
  const raw = new Uint8Array(h * (1 + w * 4))
  let p = 0
  for (let y = 0; y < h; y++) {
    raw[p++] = 0 // filter: None
    for (let x = 0; x < w; x++) {
      const dx = x - 3.5
      const dy = y - 3.5
      const fg = (y >= 1 && y <= 3 && Math.abs(dx) <= 1.6) || (y >= 5 && Math.abs(dx) <= 2.6 && dx * dx + dy * dy <= 14)
      const [r, g, b] = fg ? accent : primary
      raw[p++] = r
      raw[p++] = g
      raw[p++] = b
      raw[p++] = 255
    }
  }
  // Wrap `raw` in an uncompressed zlib stream (0x78 0x01 + BFINAL=1 stored block + Adler32)
  const zlen = 2 + 5 + raw.length + 4
  const zlib = new Uint8Array(zlen)
  zlib[0] = 0x78
  zlib[1] = 0x01
  zlib[2] = 0x01
  zlib[3] = raw.length & 0xff
  zlib[4] = (raw.length >>> 8) & 0xff
  const nlen = (~raw.length) & 0xffff
  zlib[5] = nlen & 0xff
  zlib[6] = (nlen >>> 8) & 0xff
  zlib.set(raw, 7)
  new DataView(zlib.buffer).setUint32(7 + raw.length, adler32(raw), false)

  const ihdr = new Uint8Array(13)
  const idv = new DataView(ihdr.buffer)
  idv.setUint32(0, w, false)
  idv.setUint32(4, h, false)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const c1 = pngChunk('IHDR', ihdr)
  const c2 = pngChunk('IDAT', zlib)
  const c3 = pngChunk('IEND', new Uint8Array(0))
  const png = new Uint8Array(sig.length + c1.length + c2.length + c3.length)
  png.set(sig, 0)
  png.set(c1, sig.length)
  png.set(c2, sig.length + c1.length)
  png.set(c3, sig.length + c1.length + c2.length)
  return `data:image/png;base64,${toBase64(png)}`
}

const BUILTIN_AVATARS = [
  makeSolidAvatarPngDataUrl([37, 99, 235], [219, 234, 254]),
  makeSolidAvatarPngDataUrl([16, 185, 129], [209, 250, 229]),
  makeSolidAvatarPngDataUrl([139, 92, 246], [237, 233, 254]),
  makeSolidAvatarPngDataUrl([245, 158, 11], [254, 243, 199]),
  makeSolidAvatarPngDataUrl([236, 72, 153], [252, 231, 243]),
  makeSolidAvatarPngDataUrl([14, 165, 233], [224, 242, 254]),
]

const BUILTIN_TEAM_RECORDS: Record<string, string>[] = [
  { name: '林知夏', role: '首席产品设计师', city: '上海 · 徐汇', email: 'zhixia.lin@futureox.local', avatar: BUILTIN_AVATARS[0] },
  { name: '陈叙白', role: '设计系统架构师', city: '深圳 · 南山', email: 'xubai.chen@futureox.local', avatar: BUILTIN_AVATARS[1] },
  { name: '苏晚晴', role: '交互动效设计师', city: '杭州 · 西湖', email: 'wanqing.su@futureox.local', avatar: BUILTIN_AVATARS[2] },
  { name: '周予安', role: '前端渲染工程师', city: '北京 · 朝阳', email: 'yuan.zhou@futureox.local', avatar: BUILTIN_AVATARS[3] },
  { name: 'Alex Morgan', role: 'Staff Product Designer', city: 'San Francisco', email: 'alex.morgan@futureox.local', avatar: BUILTIN_AVATARS[4] },
  { name: 'Maya Lin', role: 'Design Engineer', city: 'New York', email: 'maya.lin@futureox.local', avatar: BUILTIN_AVATARS[5] },
]

const BUILTIN_DATASETS: SketchDataset[] = [
  {
    id: 'builtin-names',
    name: '姓名 / Names',
    kind: 'text',
    builtin: true,
    items: [
      '林知夏', '陈叙白', '苏晚晴', '周予安', '沈清欢', '陆景行', '温以宁', '顾言深',
      'Alex Morgan', 'Maya Lin', 'Liam Chen', 'Sofia Patel', 'Noah Kim', 'Emma Sato',
    ],
  },
  {
    id: 'builtin-roles',
    name: '职位 / Roles',
    kind: 'text',
    builtin: true,
    items: [
      '首席产品设计师', '设计系统架构师', '前端渲染工程师', '交互动效设计师',
      '用户研究专家', '品牌视觉总监', 'Staff Product Designer', 'Design Engineer',
    ],
  },
  {
    id: 'builtin-cities',
    name: '城市 / Cities',
    kind: 'text',
    builtin: true,
    items: ['上海 · 徐汇', '北京 · 朝阳', '深圳 · 南山', '杭州 · 西湖', '成都 · 高新', '东京 · 涩谷', 'San Francisco', 'London'],
  },
  {
    id: 'builtin-avatars',
    name: '本地头像 / Local Avatars',
    kind: 'images',
    builtin: true,
    items: BUILTIN_AVATARS,
  },
  {
    id: 'builtin-team-json',
    name: '团队成员卡片 (JSON)',
    kind: 'json',
    builtin: true,
    items: BUILTIN_TEAM_RECORDS.map(r => r.name),
    records: BUILTIN_TEAM_RECORDS,
    fields: ['name', 'role', 'city', 'email', 'avatar'],
  },
]

let userDatasets: SketchDataset[] = []
const listeners = new Set<() => void>()
let cachedSnapshot: SketchDataset[] = [...BUILTIN_DATASETS]

function notifyDatasetsChanged() {
  cachedSnapshot = [...BUILTIN_DATASETS, ...userDatasets]
  for (const listener of listeners) listener()
}

export function subscribeSketchDatasets(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function listSketchDatasets(): SketchDataset[] {
  return cachedSnapshot
}

export function getSketchDataset(id: string): SketchDataset | undefined {
  return cachedSnapshot.find(d => d.id === id)
}

export function registerSketchDataset(dataset: SketchDataset): SketchDataset {
  userDatasets = [...userDatasets.filter(d => d.id !== dataset.id), dataset]
  notifyDatasetsChanged()
  return dataset
}

export function removeSketchDataset(id: string): void {
  const before = userDatasets.length
  userDatasets = userDatasets.filter(d => d.id !== id)
  if (userDatasets.length !== before) notifyDatasetsChanged()
}

export function resetUserSketchDatasetsForTests(): void {
  userDatasets = []
  notifyDatasetsChanged()
}

export function parseTxtDataset(name: string, content: string): SketchDataset {
  const byteLen = new TextEncoder().encode(content).length
  if (byteLen > MAX_TEXT_FILE_BYTES) throw new Error('TXT 数据集不能超过 4 MB')
  const items = content
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .slice(0, MAX_DATASET_RECORDS)
  if (!items.length) throw new Error('TXT 数据集不包含任何非空行')
  return {
    id: `txt-${uid()}`,
    name: name.replace(/\.txt$/i, '') || 'TXT Dataset',
    kind: 'text',
    items,
  }
}

function assertSafeJsonObject(value: unknown, depth = 0): void {
  if (depth > 16) throw new Error('JSON 数据集嵌套层级超限')
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) assertSafeJsonObject(item, depth + 1)
    return
  }
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(k)) throw new Error(`JSON 数据集包含不安全字段名：${k}`)
    assertSafeJsonObject(v, depth + 1)
  }
}

export function parseJsonDataset(name: string, content: string): SketchDataset {
  const byteLen = new TextEncoder().encode(content).length
  if (byteLen > MAX_TEXT_FILE_BYTES) throw new Error('JSON 数据集不能超过 4 MB')
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    throw new Error('JSON 数据集语法无效')
  }
  assertSafeJsonObject(parsed)
  const rawList: unknown[] | undefined = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? Object.values(parsed as Record<string, unknown>).find((v): v is unknown[] => Array.isArray(v))
      : undefined
  if (!rawList?.length) throw new Error('JSON 数据集需要非空数组')
  const bounded = rawList.slice(0, MAX_DATASET_RECORDS)
  if (bounded.every(item => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')) {
    const items = bounded.map(item => String(item)).filter(Boolean)
    if (!items.length) throw new Error('JSON 数据集没有可用文本项')
    return {
      id: `json-${uid()}`,
      name: name.replace(/\.json$/i, '') || 'JSON Dataset',
      kind: 'json',
      items,
    }
  }
  const fieldSet = new Set<string>()
  const records: Record<string, string>[] = []
  for (const row of bounded) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const flat: Record<string, string> = {}
    for (const [key, val] of Object.entries(row as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(key)) continue
      if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
        flat[key] = String(val)
        fieldSet.add(key)
      }
    }
    if (Object.keys(flat).length) records.push(flat)
  }
  const fields = [...fieldSet]
  if (!records.length || !fields.length) {
    throw new Error('JSON 对象数据集需要至少包含一个标量字段')
  }
  const primaryField = fields[0]
  return {
    id: `json-${uid()}`,
    name: name.replace(/\.json$/i, '') || 'JSON Dataset',
    kind: 'json',
    items: records.map(r => r[primaryField] ?? Object.values(r)[0] ?? ''),
    records,
    fields,
  }
}

function detectImageMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

export async function mountLocalImageFiles(name: string, files: Iterable<File>): Promise<SketchDataset> {
  const list = [...files]
    .filter(f => /\.(png|jpe?g|webp)$/i.test(f.name) || /^image\/(png|jpeg|webp)$/i.test(f.type))
    .slice(0, MAX_IMAGE_COUNT)
  if (!list.length) throw new Error('未找到支持的本地图片文件（支持 PNG / JPEG / WebP）')
  const items: string[] = []
  for (const file of list) {
    if (file.size > MAX_IMAGE_FILE_BYTES) {
      throw new Error(`图片文件 ${file.name} 超过 8 MB 上限`)
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    const mime = detectImageMime(bytes)
    if (!mime) throw new Error(`图片文件 ${file.name} 头签名不是有效的 PNG/JPEG/WebP`)
    items.push(`data:${mime};base64,${toBase64(bytes)}`)
  }
  const dataset: SketchDataset = {
    id: `img-${uid()}`,
    name: name.trim() || '本地图片目录',
    kind: 'images',
    items,
  }
  return registerSketchDataset(dataset)
}

export async function mountLocalDataFile(file: File): Promise<SketchDataset> {
  if (file.size > MAX_TEXT_FILE_BYTES) throw new Error('数据文件不能超过 4 MB')
  const text = await file.text()
  const dataset = /\.json$/i.test(file.name)
    ? parseJsonDataset(file.name, text)
    : parseTxtDataset(file.name, text)
  return registerSketchDataset(dataset)
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0
  return () => {
    t = (t + 0x6d2b79f5) >>> 0
    let r = Math.imul(t ^ (t >>> 15), 1 | t)
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r)
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

function selectIndices(poolSize: number, count: number, order: SketchDataOrder, seed: number, startCursor = 0): number[] {
  if (poolSize <= 0 || count <= 0) return []
  if (order === 'sequential') {
    return Array.from({ length: count }, (_, idx) => (startCursor + idx) % poolSize)
  }
  const rand = mulberry32(seed)
  const out: number[] = []
  while (out.length < count) {
    const deck = Array.from({ length: poolSize }, (_, i) => i)
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1))
      const tmp = deck[i]
      deck[i] = deck[j]
      deck[j] = tmp
    }
    for (const pick of deck) {
      if (out.length < count) out.push(pick)
    }
  }
  return out
}

function isImageDataUri(value: string | undefined): value is string {
  return typeof value === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
}

function clampTextRuns(node: DesignNode) {
  if (!node.textRuns?.length) return
  const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null
  const boundaries = new Set<number>([0, node.text.length])
  if (segmenter) {
    for (const seg of segmenter.segment(node.text)) boundaries.add(seg.index)
  } else {
    for (let i = 0; i <= node.text.length; i++) boundaries.add(i)
  }
  const sorted = [...boundaries].sort((a, b) => a - b)
  const snapDown = (pos: number) => {
    let best = 0
    for (const b of sorted) {
      if (b <= pos) best = b
      else break
    }
    return best
  }
  node.textRuns = node.textRuns
    .map(r => ({ ...r, start: snapDown(Math.min(r.start, node.text.length)), end: snapDown(Math.min(r.end, node.text.length)) }))
    .filter(r => r.start < r.end)
  if (!node.textRuns.length) delete node.textRuns
}

function applyImageFillToNode(node: DesignNode, dataUrl: string) {
  const existingIdx = node.fills.findIndex(f => f.kind === 'image')
  if (existingIdx >= 0) {
    node.fills[existingIdx] = { ...node.fills[existingIdx], image: dataUrl, visible: true }
  } else {
    const imgPaint = paint('#ffffff', 'image')
    imgPaint.image = dataUrl
    imgPaint.fit = 'cover'
    node.fills = [...node.fills, imgPaint]
  }
}

function readDataBindings(doc: DesignDocument): Record<string, SketchNodeDataBinding> {
  const raw = doc.fdCompatibility?.extensions?.[SKETCH_DATA_EXTENSION_KEY] as
    | { bindings?: Record<string, SketchNodeDataBinding>; datasets?: SketchDataset[] }
    | undefined
  if (Array.isArray(raw?.datasets)) {
    for (const ds of raw.datasets) {
      if (ds && typeof ds.id === 'string' && !ds.builtin && !getSketchDataset(ds.id)) {
        registerSketchDataset(ds)
      }
    }
  }
  return raw?.bindings && typeof raw.bindings === 'object' ? { ...raw.bindings } : {}
}

function writeDataBindings(doc: DesignDocument, bindings: Record<string, SketchNodeDataBinding>) {
  const cleaned: Record<string, SketchNodeDataBinding> = {}
  const usedCustomIds = new Set<string>()
  for (const [id, b] of Object.entries(bindings)) {
    if (doc.nodes[id]) {
      cleaned[id] = b
      usedCustomIds.add(b.datasetId)
    }
  }
  if (!Object.keys(cleaned).length) {
    if (doc.fdCompatibility?.extensions?.[SKETCH_DATA_EXTENSION_KEY]) {
      delete doc.fdCompatibility.extensions[SKETCH_DATA_EXTENSION_KEY]
    }
    return
  }
  const customDatasets = userDatasets.filter(
    ds => usedCustomIds.has(ds.id) && ds.kind !== 'images',
  )
  doc.fdCompatibility ??= {
    contractVersion: 1,
    requiredCapabilities: [],
    extensions: {},
  }
  doc.fdCompatibility.extensions[SKETCH_DATA_EXTENSION_KEY] = {
    bindings: cleaned,
    ...(customDatasets.length ? { datasets: customDatasets } : {}),
  }
}

function collectTemplateTargets(doc: DesignDocument, componentId: string): {
  textLayers: Array<{ key: string; name: string; propId?: string }>
  imageLayers: Array<{ key: string; name: string }>
} {
  const root = doc.nodes[componentId]
  const textLayers: Array<{ key: string; name: string; propId?: string }> = []
  const imageLayers: Array<{ key: string; name: string }> = []
  if (!root?.component) return { textLayers, imageLayers }
  const propsByTarget = new Map<string, string>()
  for (const [propId, prop] of Object.entries(root.component.properties)) {
    if (prop.kind === 'text' && !prop.unbound && prop.targetKey) {
      propsByTarget.set(prop.targetKey, propId)
    }
  }
  const walk = (id: string) => {
    const n = doc.nodes[id]
    if (!n) return
    for (const childId of n.children) {
      const ch = doc.nodes[childId]
      if (!ch) continue
      const key = ch.componentKey || ch.id
      if (ch.kind === 'text') {
        textLayers.push({ key, name: ch.name, propId: propsByTarget.get(key) ?? propsByTarget.get(ch.id) })
      } else if (['rectangle', 'ellipse', 'polygon', 'star', 'frame'].includes(ch.kind)) {
        if (ch.fills.some(f => f.kind === 'image') || /avatar|photo|image|cover|thumb|头像|封面|图/i.test(ch.name)) {
          imageLayers.push({ key, name: ch.name })
        }
      }
      if (!ch.instance) walk(childId)
    }
  }
  walk(componentId)
  return { textLayers, imageLayers }
}

function matchRecordFieldForLayer(record: Record<string, string>, layerName: string, explicitField?: string): string | undefined {
  if (explicitField && record[explicitField] !== undefined) return record[explicitField]
  const lower = layerName.trim().toLowerCase()
  for (const [k, v] of Object.entries(record)) {
    if (k.toLowerCase() === lower || lower.includes(k.toLowerCase())) return v
  }
  return undefined
}

function applyDatasetItemToNode(
  doc: DesignDocument,
  target: DesignNode,
  dataset: SketchDataset,
  pickIndex: number,
  explicitField?: string,
): boolean {
  const record = dataset.records?.[pickIndex % (dataset.records.length || 1)]
  const rawItem = record && explicitField && record[explicitField] !== undefined
    ? record[explicitField]
    : dataset.items[pickIndex % dataset.items.length]

  if (target.instance && !target.instanceOrigin) {
    const { textLayers, imageLayers } = collectTemplateTargets(doc, target.instance.componentId)
    let changed = false
    if (dataset.kind === 'images' || isImageDataUri(rawItem)) {
      const imgLayer = imageLayers[0]
      if (imgLayer && isImageDataUri(rawItem)) {
        const imgPaint = paint('#ffffff', 'image')
        imgPaint.image = rawItem
        imgPaint.fit = 'cover'
        target.instance.overrides[imgLayer.key] = {
          ...target.instance.overrides[imgLayer.key],
          fills: [imgPaint],
        }
        changed = true
      }
      return changed
    }
    if (record && !explicitField) {
      for (const tl of textLayers) {
        const matched = matchRecordFieldForLayer(record, tl.name)
        if (matched !== undefined && !isImageDataUri(matched)) {
          target.instance.overrides[tl.key] = { ...target.instance.overrides[tl.key], text: matched }
          if (tl.propId) target.instance.propertyValues[tl.propId] = matched
          changed = true
        }
      }
      for (const il of imageLayers) {
        const matchedImg = matchRecordFieldForLayer(record, il.name)
        if (isImageDataUri(matchedImg)) {
          const imgPaint = paint('#ffffff', 'image')
          imgPaint.image = matchedImg
          imgPaint.fit = 'cover'
          target.instance.overrides[il.key] = { ...target.instance.overrides[il.key], fills: [imgPaint] }
          changed = true
        }
      }
      if (changed) return true
    }
    const primaryText = explicitField
      ? textLayers.find(tl => tl.name.toLowerCase().includes(explicitField.toLowerCase())) ?? textLayers[0]
      : textLayers[0]
    if (primaryText && rawItem !== undefined && !isImageDataUri(rawItem)) {
      target.instance.overrides[primaryText.key] = {
        ...target.instance.overrides[primaryText.key],
        text: rawItem,
      }
      if (primaryText.propId) target.instance.propertyValues[primaryText.propId] = rawItem
      return true
    }
    return false
  }

  if (target.kind === 'text') {
    if (dataset.kind === 'images' || isImageDataUri(rawItem)) return false
    const value = record && !explicitField
      ? (matchRecordFieldForLayer(record, target.name) ?? rawItem)
      : rawItem
    if (value === undefined) return false
    target.text = value
    clampTextRuns(target)
    return true
  }

  if (['rectangle', 'ellipse', 'polygon', 'star', 'frame', 'vector'].includes(target.kind)) {
    const imgCandidate = isImageDataUri(rawItem)
      ? rawItem
      : record
        ? Object.values(record).find(isImageDataUri)
        : undefined
    if (imgCandidate) {
      applyImageFillToNode(target, imgCandidate)
      return true
    }
    // Container frame with multiple child text/avatar layers (e.g. a repeatable card group/frame):
    if (record && target.children.length > 0) {
      let childChanged = false
      const visitCard = (id: string) => {
        const ch = doc.nodes[id]
        if (!ch || ch.instanceOrigin) return
        if (ch.kind === 'text') {
          const val = matchRecordFieldForLayer(record, ch.name, explicitField)
          if (val !== undefined && !isImageDataUri(val)) {
            ch.text = val
            clampTextRuns(ch)
            childChanged = true
          }
        } else if (['rectangle', 'ellipse', 'polygon', 'star'].includes(ch.kind)) {
          const imgVal = matchRecordFieldForLayer(record, ch.name, explicitField)
          if (isImageDataUri(imgVal)) {
            applyImageFillToNode(ch, imgVal)
            childChanged = true
          }
        }
        if (!ch.instance) ch.children.forEach(visitCard)
      }
      target.children.forEach(visitCard)
      return childChanged
    }
  }
  return false
}

function orderedTargetIds(doc: DesignDocument, pageId: string, rawIds: string[]): string[] {
  const entries = new Map(scene(doc, pageId).map(e => [e.id, e.bounds]))
  return [...new Set(rawIds)]
    .filter(id => !!doc.nodes[id] && !doc.nodes[id].instanceOrigin && !doc.nodes[id].locked)
    .sort((a, b) => {
      const ba = entries.get(a)
      const bb = entries.get(b)
      if (!ba || !bb) return 0
      if (Math.abs(ba.y - bb.y) > 4) return ba.y - bb.y
      return ba.x - bb.x
    })
}

export function populateSketchData(
  editor: Editor,
  options: {
    datasetId: string
    targetIds?: string[]
    order?: SketchDataOrder
    field?: string
    seed?: number
  },
): { populated: number; dataset: SketchDataset } {
  const dataset = getSketchDataset(options.datasetId)
  if (!dataset) throw new Error('未找到指定的本地数据集')
  const pageId = editor.state.page
  const requestedIds = options.targetIds?.length ? options.targetIds : editor.state.selection
  const targets = orderedTargetIds(editor.state.doc, pageId, requestedIds)
  if (!targets.length) throw new Error('请先选择需要填充的文本、形状或组件实例图层')

  const order: SketchDataOrder = options.order ?? 'sequential'
  const seed = options.seed ?? Date.now()
  const poolSize = dataset.records?.length || dataset.items.length
  const indices = selectIndices(poolSize, targets.length, order, seed, 0)
  let populated = 0

  editor.change(`Sketch Data 填充：${dataset.name}`, draft => {
    const bindings = readDataBindings(draft)
    for (let i = 0; i < targets.length; i++) {
      const id = targets[i]
      const target = draft.nodes[id]
      if (!target) continue
      const pick = indices[i] ?? 0
      if (applyDatasetItemToNode(draft, target, dataset, pick, options.field)) {
        bindings[id] = {
          datasetId: dataset.id,
          order,
          ...(options.field ? { field: options.field } : {}),
          cursor: pick + 1,
        }
        populated++
      }
    }
    if (!populated) {
      throw new Error('所选图层类型与当前数据集不匹配（文本数据集需选择文本/组件实例，图片数据集需选择形状/头像或含图片槽位的实例）')
    }
    writeDataBindings(draft, bindings)
  })

  return { populated, dataset }
}

export function countBoundSketchDataNodes(doc: DesignDocument, ids?: string[]): number {
  const bindings = readDataBindings(doc)
  if (ids?.length) return ids.filter(id => !!bindings[id] && !!doc.nodes[id]).length
  return Object.keys(bindings).filter(id => !!doc.nodes[id]).length
}

export function refreshSketchData(
  editor: Editor,
  targetIds?: string[],
  seed = Date.now(),
): { refreshed: number } {
  const currentBindings = readDataBindings(editor.state.doc)
  const selectionMatches = (targetIds?.length ? targetIds : editor.state.selection).filter(
    id => !!currentBindings[id] && !!editor.state.doc.nodes[id],
  )
  const candidateIds = selectionMatches.length
    ? selectionMatches
    : Object.keys(currentBindings).filter(id => !!editor.state.doc.nodes[id])
  const ordered = orderedTargetIds(editor.state.doc, editor.state.page, candidateIds)
  if (!ordered.length) throw new Error('当前没有已绑定 Sketch Data 的图层可刷新')

  let refreshed = 0
  editor.change('刷新 Sketch Data 填充数据', draft => {
    const bindings = readDataBindings(draft)
    // Group by datasetId + order + field so random decks stay deduplicated across sibling cards!
    const groups = new Map<string, string[]>()
    for (const id of ordered) {
      const b = bindings[id]
      if (!b) continue
      const key = `${b.datasetId}::${b.order}::${b.field || ''}`
      const list = groups.get(key) ?? []
      list.push(id)
      groups.set(key, list)
    }
    let groupIdx = 0
    for (const [, ids] of groups) {
      const firstBinding = bindings[ids[0]]
      const dataset = getSketchDataset(firstBinding.datasetId)
      if (!dataset) continue
      const poolSize = dataset.records?.length || dataset.items.length
      const startCursor = firstBinding.cursor || 1
      const indices = selectIndices(
        poolSize,
        ids.length,
        firstBinding.order,
        seed + groupIdx * 7919,
        startCursor,
      )
      groupIdx++
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i]
        const target = draft.nodes[id]
        if (!target) continue
        const pick = indices[i] ?? 0
        if (applyDatasetItemToNode(draft, target, dataset, pick, firstBinding.field)) {
          bindings[id] = {
            ...bindings[id],
            cursor: (startCursor + i + 1) % Math.max(1, poolSize),
          }
          refreshed++
        }
      }
    }
    writeDataBindings(draft, bindings)
  })
  return { refreshed }
}
