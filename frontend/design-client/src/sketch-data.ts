import type { Editor } from './engine'
import { isProtectedPage } from './fig-document'
import { allParents, scene } from './geometry'
import { interactivePath } from './selection-hierarchy'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { SKETCH_DATA_CATALOG_BYTES } from './sketch-data-contract'
import { cloneValue } from './draft'
import { node, paint, uid, type ComponentInstance, type DesignDocument, type DesignNode, type Paint, type Point } from './model'
import { effectiveComponentProperties } from './components'
import { componentPropertyBindingPath } from './component-property-variables'
import { graphemeBoundarySnapDown } from './intl-text'
import { bytesToBase64, utf8ByteLength } from './shared/encoding'
import { adler32, crc32 } from './shared/checksums'
import { disabledOverrideFields } from './disabled-override-fields'
import { isEffectivelyLocked } from './layer-lock'
import { isNodeOnProtectedPage } from './protected-page-guard'
import { sketchSourceDisabledFields } from './sketch-source-overrides'
import { unbindNodeProperties } from './node-bindings'
import { remapTextRunBindings } from './text'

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

const MAX_TEXT_FILE_BYTES = 4 * 1024 * 1024
const MAX_IMAGE_FILE_BYTES = 8 * 1024 * 1024
const MAX_DATASET_RECORDS = 5000
const MAX_IMAGE_COUNT = 128
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, data.length, false)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
  return out
}

/** Generate a valid 64x64 stylized portrait avatar PNG data URL completely
 * offline without Canvas/network. A larger deterministic asset keeps built-in
 * Data fills crisp instead of the legacy 8x8 color block (#4826). */
export function makeSolidAvatarPngDataUrl(primary: [number, number, number], accent: [number, number, number]): string {
  const w = 64
  const h = 64
  const raw = new Uint8Array(h * (1 + w * 4))
  const mix = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] => [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ]
  const white: [number, number, number] = [255, 255, 255]
  const ink: [number, number, number] = [32, 33, 36]
  const hair = mix(primary, ink, 0.45)
  const shirt = mix(primary, ink, 0.18)
  const skin = mix(accent, white, 0.25)
  const backdropTop = mix(primary, white, 0.72)
  const backdropBottom = mix(accent, white, 0.35)
  const insideEllipse = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) => {
    const dx = (x - cx) / rx
    const dy = (y - cy) / ry
    return dx * dx + dy * dy <= 1
  }
  let p = 0
  for (let y = 0; y < h; y++) {
    raw[p++] = 0 // filter: None
    const v = (y + 0.5) / h
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w
      let rgb = mix(backdropTop, backdropBottom, Math.min(1, Math.max(0, (u * 0.35 + v * 0.65))))
      // Shoulders / shirt
      if (insideEllipse(u, v, 0.5, 0.98, 0.36, 0.34)) rgb = shirt
      // Neck
      if (u >= 0.44 && u <= 0.56 && v >= 0.57 && v <= 0.73) rgb = mix(skin, primary, 0.08)
      // Hair cap behind the face
      if (insideEllipse(u, v, 0.5, 0.39, 0.26, 0.28)) rgb = hair
      // Face
      if (insideEllipse(u, v, 0.5, 0.45, 0.19, 0.22)) rgb = skin
      // Fringe
      if (insideEllipse(u, v, 0.49, 0.25, 0.2, 0.11)) rgb = hair
      // Simple eyes and smile for a readable miniature portrait
      const eyeL = insideEllipse(u, v, 0.43, 0.44, 0.018, 0.022)
      const eyeR = insideEllipse(u, v, 0.57, 0.44, 0.018, 0.022)
      if (eyeL || eyeR) rgb = ink
      const smileY = 0.52 + ((u - 0.5) ** 2) * 0.8
      if (u >= 0.44 && u <= 0.56 && Math.abs(v - smileY) <= 0.012) rgb = mix(primary, ink, 0.3)
      // Soft collar highlight
      if (u >= 0.42 && u <= 0.58 && v >= 0.68 && v <= 0.72) rgb = mix(shirt, white, 0.2)
      const [r, g, b] = rgb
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
  return `data:image/png;base64,${bytesToBase64(png)}`
}

/** Generate an offline 64x64 opaque tile pattern PNG without Canvas or network. */
function makeTilePatternPngDataUrl(background: [number, number, number], foreground: [number, number, number], motif: (x: number, y: number) => boolean): string {
  const w = 64, h = 64
  const raw = new Uint8Array(h * (1 + w * 4))
  let p = 0
  for (let y = 0; y < h; y++) {
    raw[p++] = 0
    for (let x = 0; x < w; x++) {
      const [r, g, b] = motif(x, y) ? foreground : background
      raw[p++] = r; raw[p++] = g; raw[p++] = b; raw[p++] = 255
    }
  }
  const zlen = 2 + 5 + raw.length + 4
  const zlib = new Uint8Array(zlen)
  zlib[0] = 0x78; zlib[1] = 0x01; zlib[2] = 0x01
  zlib[3] = raw.length & 0xff; zlib[4] = (raw.length >>> 8) & 0xff
  const nlen = (~raw.length) & 0xffff
  zlib[5] = nlen & 0xff; zlib[6] = (nlen >>> 8) & 0xff
  zlib.set(raw, 7)
  new DataView(zlib.buffer).setUint32(7 + raw.length, adler32(raw), false)
  const ihdr = new Uint8Array(13)
  const idv = new DataView(ihdr.buffer)
  idv.setUint32(0, w, false); idv.setUint32(4, h, false)
  ihdr[8] = 8; ihdr[9] = 6
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const c1 = pngChunk('IHDR', ihdr), c2 = pngChunk('IDAT', zlib), c3 = pngChunk('IEND', new Uint8Array(0))
  const png = new Uint8Array(sig.length + c1.length + c2.length + c3.length)
  png.set(sig, 0); png.set(c1, sig.length); png.set(c2, sig.length + c1.length); png.set(c3, sig.length + c1.length + c2.length)
  return `data:image/png;base64,${bytesToBase64(png)}`
}

const BUILTIN_TILE_PATTERNS = [
  makeTilePatternPngDataUrl([245, 247, 250], [99, 102, 241], (x, y) => x % 16 < 3 && y % 16 < 3),
  makeTilePatternPngDataUrl([255, 247, 237], [249, 115, 22], (x, y) => (x + y) % 16 < 3),
  makeTilePatternPngDataUrl([240, 253, 244], [22, 163, 74], (x, y) => (Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0),
  makeTilePatternPngDataUrl([239, 246, 255], [37, 99, 235], (x, y) => x % 16 === 0 || y % 16 === 0),
  makeTilePatternPngDataUrl([253, 242, 248], [219, 39, 119], (x, y) => Math.abs(x % 16 - 8) + Math.abs(y % 16 - 8) <= 3),
  makeTilePatternPngDataUrl([250, 245, 255], [124, 58, 237], (x, y) => ((x + y) % 16 < 8) !== (y % 16 < 8)),
]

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
    name: '姓名',
    kind: 'text',
    builtin: true,
    items: [
      '林知夏', '陈叙白', '苏晚晴', '周予安', '沈清欢', '陆景行', '温以宁', '顾言深',
      'Alex Morgan', 'Maya Lin', 'Liam Chen', 'Sofia Patel', 'Noah Kim', 'Emma Sato',
    ],
  },
  {
    id: 'builtin-roles',
    name: '职位',
    kind: 'text',
    builtin: true,
    items: [
      '首席产品设计师', '设计系统架构师', '前端渲染工程师', '交互动效设计师',
      '用户研究专家', '品牌视觉总监', 'Staff Product Designer', 'Design Engineer',
    ],
  },
  {
    id: 'builtin-cities',
    name: '城市',
    kind: 'text',
    builtin: true,
    items: ['上海 · 徐汇', '北京 · 朝阳', '深圳 · 南山', '杭州 · 西湖', '成都 · 高新', '东京 · 涩谷', 'San Francisco', 'London'],
  },
  {
    id: 'builtin-avatars',
    name: '本地头像',
    kind: 'images',
    builtin: true,
    items: BUILTIN_AVATARS,
  },
  {
    id: 'builtin-tile-patterns',
    name: '平铺图案',
    kind: 'images',
    builtin: true,
    items: BUILTIN_TILE_PATTERNS,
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

const BUILTIN_TEAM_RECORDS_EN: Record<string, string>[] = [
  { name: 'Alex Morgan', role: 'Staff Product Designer', city: 'San Francisco', email: 'alex.morgan@futureox.local', avatar: BUILTIN_AVATARS[0] },
  { name: 'Maya Lin', role: 'Design Engineer', city: 'New York', email: 'maya.lin@futureox.local', avatar: BUILTIN_AVATARS[1] },
  { name: 'Liam Chen', role: 'Design Systems Architect', city: 'Seattle', email: 'liam.chen@futureox.local', avatar: BUILTIN_AVATARS[2] },
  { name: 'Sofia Patel', role: 'Motion Designer', city: 'London', email: 'sofia.patel@futureox.local', avatar: BUILTIN_AVATARS[3] },
  { name: 'Noah Kim', role: 'Frontend Rendering Engineer', city: 'Toronto', email: 'noah.kim@futureox.local', avatar: BUILTIN_AVATARS[4] },
  { name: 'Emma Sato', role: 'UX Researcher', city: 'Tokyo', email: 'emma.sato@futureox.local', avatar: BUILTIN_AVATARS[5] },
]

const BUILTIN_DATASETS_EN: SketchDataset[] = [
  {
    id: 'builtin-names',
    name: 'Names',
    kind: 'text',
    builtin: true,
    items: [
      'Alex Morgan', 'Maya Lin', 'Liam Chen', 'Sofia Patel', 'Noah Kim', 'Emma Sato',
      'Lucas Brooks', 'Hannah Lee', 'Oliver Reed', 'Chloe Park', 'Ethan Ward', 'Aria Brooks',
    ],
  },
  {
    id: 'builtin-roles',
    name: 'Roles',
    kind: 'text',
    builtin: true,
    items: [
      'Staff Product Designer', 'Design Systems Architect', 'Frontend Rendering Engineer', 'Motion Designer',
      'UX Researcher', 'Brand Director', 'Design Engineer', 'Principal Product Designer',
    ],
  },
  {
    id: 'builtin-cities',
    name: 'Cities',
    kind: 'text',
    builtin: true,
    items: ['San Francisco', 'New York', 'London', 'Seattle', 'Toronto', 'Tokyo', 'Berlin', 'Singapore'],
  },
  {
    id: 'builtin-avatars',
    name: 'Local Avatars',
    kind: 'images',
    builtin: true,
    items: BUILTIN_AVATARS,
  },
  {
    id: 'builtin-tile-patterns',
    name: 'Tile Patterns',
    kind: 'images',
    builtin: true,
    items: BUILTIN_TILE_PATTERNS,
  },
  {
    id: 'builtin-team-json',
    name: 'Team Member Cards (JSON)',
    kind: 'json',
    builtin: true,
    items: BUILTIN_TEAM_RECORDS_EN.map(r => r.name),
    records: BUILTIN_TEAM_RECORDS_EN,
    fields: ['name', 'role', 'city', 'email', 'avatar'],
  },
]

export const SKETCH_DATA_REGISTRY_KEY = 'forma.sketch-data-registry.v1'
const MAX_GLOBAL_DATASETS = 64
const MAX_GLOBAL_STORAGE_BYTES = 4 * 1024 * 1024
const REVEAL_TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const datasetRevealTokens = new Map<string, string>()
export function rememberSketchDatasetRevealToken(id: string, token: string) {
  if (!id || typeof token !== 'string' || !REVEAL_TOKEN_RE.test(token)) return
  datasetRevealTokens.set(id, token)
  while (datasetRevealTokens.size > 256) datasetRevealTokens.delete(datasetRevealTokens.keys().next().value as string)
}
export function sketchDatasetRevealToken(id: string): string | undefined {
  return datasetRevealTokens.get(id)
}
export function forgetSketchDatasetRevealToken(id: string) {
  datasetRevealTokens.delete(id)
}

type SketchDataRegistryState = Readonly<{
  datasets: readonly SketchDataset[]
  disabledIds: readonly string[]
}>

type PersistedSketchDataRegistry = {
  version: 1
  datasets?: unknown[]
  disabledIds?: unknown[]
}

const EMPTY_DATA_REGISTRY: SketchDataRegistryState = Object.freeze({
  datasets: Object.freeze([]),
  disabledIds: Object.freeze([]),
})

let globalDataLoaded = false
let globalDataRaw: string | null | undefined
let globalDataState: SketchDataRegistryState = EMPTY_DATA_REGISTRY
const globalDataListeners = new Set<() => void>()

function globalDataStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

function sanitizeStoredDataset(raw: unknown): SketchDataset | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const value = raw as Partial<SketchDataset>
  if (
    typeof value.id !== 'string' || !value.id || FORBIDDEN_KEYS.has(value.id) || value.id.startsWith('builtin-') ||
    typeof value.name !== 'string' || !value.name.trim() ||
    (value.kind !== 'text' && value.kind !== 'json' && value.kind !== 'images') ||
    !Array.isArray(value.items)
  ) return undefined
  const items = value.items.filter((item): item is string => typeof item === 'string')
  if (!items.length || items.length > MAX_DATASET_RECORDS) return undefined
  if (value.kind === 'images' && (items.length > MAX_IMAGE_COUNT || items.length !== value.items.length || !items.every(isImageDataUri))) {
    return undefined
  }
  const dataset: SketchDataset = {
    id: value.id,
    name: value.name.trim(),
    kind: value.kind,
    items,
  }
  if (value.kind === 'json' && Array.isArray(value.records) && value.records.length) {
    const records: Record<string, string>[] = []
    for (const row of value.records.slice(0, MAX_DATASET_RECORDS)) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue
      const clean: Record<string, string> = {}
      for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
        if (!k || FORBIDDEN_KEYS.has(k) || typeof v !== 'string') continue
        clean[k] = v
      }
      if (Object.keys(clean).length) records.push(clean)
    }
    if (records.length) {
      dataset.records = records
      dataset.fields = Array.isArray(value.fields)
        ? value.fields.filter((f): f is string => typeof f === 'string' && !FORBIDDEN_KEYS.has(f))
        : [...new Set(records.flatMap(r => Object.keys(r)))]
    }
  }
  return dataset
}

function loadGlobalDataRegistry() {
  const store = globalDataStorage()
  let raw: string | null = null
  try { raw = store?.getItem(SKETCH_DATA_REGISTRY_KEY) ?? null } catch { raw = null }
  if (globalDataLoaded && raw === globalDataRaw) return
  globalDataLoaded = true
  globalDataRaw = raw
  if (!raw) {
    globalDataState = EMPTY_DATA_REGISTRY
    return
  }
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedSketchDataRegistry>
    const seen = new Set<string>()
    const datasets: SketchDataset[] = []
    for (const entry of Array.isArray(parsed.datasets) ? parsed.datasets : []) {
      const ds = sanitizeStoredDataset(entry)
      if (!ds || seen.has(ds.id)) continue
      seen.add(ds.id)
      datasets.push(ds)
      if (datasets.length >= MAX_GLOBAL_DATASETS) break
    }
    const disabledSet = new Set<string>()
    for (const id of Array.isArray(parsed.disabledIds) ? parsed.disabledIds : []) {
      if (typeof id === 'string' && id && !FORBIDDEN_KEYS.has(id)) disabledSet.add(id)
    }
    globalDataState = Object.freeze({
      datasets: Object.freeze(datasets),
      disabledIds: Object.freeze([...disabledSet]),
    })
  } catch {
    globalDataState = EMPTY_DATA_REGISTRY
  }
}

function notifyGlobalData() {
  for (const listener of [...globalDataListeners]) listener()
}

function persistGlobalDataRegistry(next: SketchDataRegistryState): boolean {
  globalDataLoaded = true
  globalDataState = Object.freeze({
    datasets: Object.freeze([...next.datasets]),
    disabledIds: Object.freeze([...next.disabledIds]),
  })
  let saved = false
  const store = globalDataStorage()
  if (store) {
    try {
      const payload = JSON.stringify({ version: 1, datasets: globalDataState.datasets, disabledIds: globalDataState.disabledIds })
      if (payload.length <= MAX_GLOBAL_STORAGE_BYTES) {
        store.setItem(SKETCH_DATA_REGISTRY_KEY, payload)
        globalDataRaw = payload
        saved = true
      }
    } catch {
      saved = false
    }
  }
  notifyGlobalData()
  return saved
}

const dataDialogOpeners = new WeakMap<Editor, () => boolean>()
export function bindSketchDataDialog(editor: Editor, open: () => boolean) {
  dataDialogOpeners.set(editor, open)
  return () => { if (dataDialogOpeners.get(editor) === open) dataDialogOpeners.delete(editor) }
}
export function requestSketchDataDialog(editor: Editor): boolean {
  return dataDialogOpeners.get(editor)?.() ?? false
}

export function sketchDataRegistrySnapshot(): SketchDataRegistryState {
  loadGlobalDataRegistry()
  return globalDataState
}

function onGlobalDataStorage(event: StorageEvent) {
  if (event.key !== SKETCH_DATA_REGISTRY_KEY && event.key !== null) return
  loadGlobalDataRegistry()
  notifyGlobalData()
}

export function subscribeSketchDataRegistry(listener: () => void): () => void {
  loadGlobalDataRegistry()
  globalDataListeners.add(listener)
  if (globalDataListeners.size === 1 && typeof window !== 'undefined') {
    window.addEventListener('storage', onGlobalDataStorage)
  }
  return () => {
    globalDataListeners.delete(listener)
    if (!globalDataListeners.size && typeof window !== 'undefined') {
      window.removeEventListener('storage', onGlobalDataStorage)
    }
  }
}

export function isSketchDatasetEnabled(id: string): boolean {
  return !sketchDataRegistrySnapshot().disabledIds.includes(id)
}

export function setSketchDatasetEnabled(id: string, enabled: boolean): boolean {
  if (!id || FORBIDDEN_KEYS.has(id)) return false
  const current = sketchDataRegistrySnapshot()
  const nextDisabled = enabled
    ? current.disabledIds.filter(item => item !== id)
    : current.disabledIds.includes(id) ? current.disabledIds : [...current.disabledIds, id]
  return persistGlobalDataRegistry({ datasets: current.datasets, disabledIds: nextDisabled })
}

function validateSketchDatasetId(dataset: SketchDataset) {
  if (!dataset.id || FORBIDDEN_KEYS.has(dataset.id) || dataset.id.startsWith('builtin-')) {
    throw new Error('数据集 ID 无效或已存在')
  }
}

function validateSketchDataset(dataset: SketchDataset): SketchDataset {
  validateSketchDatasetId(dataset)
  if (typeof dataset.name !== 'string' || !dataset.name.trim()) {
    throw new Error('数据集名称不能为空')
  }
  if (dataset.kind !== 'text' && dataset.kind !== 'json' && dataset.kind !== 'images') {
    throw new Error('数据集类型无效')
  }
  if (
    !Array.isArray(dataset.items) ||
    !dataset.items.length ||
    dataset.items.length > MAX_DATASET_RECORDS ||
    !dataset.items.every(item => typeof item === 'string')
  ) {
    throw new Error('数据集条目无效')
  }
  if (dataset.kind === 'images') {
    if (dataset.items.length > MAX_IMAGE_COUNT || !dataset.items.every(isImageDataUri)) {
      throw new Error('图片数据集包含无效图片地址')
    }
  }
  if (dataset.kind === 'json' && dataset.records !== undefined) {
    if (!Array.isArray(dataset.records) || dataset.records.length > MAX_DATASET_RECORDS) {
      throw new Error('JSON 数据集记录无效')
    }
    for (const row of dataset.records) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('JSON 数据集记录无效')
      for (const [k, v] of Object.entries(row)) {
        if (!k || FORBIDDEN_KEYS.has(k) || typeof v !== 'string') throw new Error('JSON 数据集字段无效')
      }
    }
    if (dataset.fields !== undefined) {
      if (!Array.isArray(dataset.fields) || !dataset.fields.every(f => typeof f === 'string' && !FORBIDDEN_KEYS.has(f))) {
        throw new Error('JSON 数据集字段列表无效')
      }
    }
  }
  const copy = cloneValue(dataset)
  copy.name = copy.name.trim()
  return copy
}

function planGlobalSketchDatasets(datasets: readonly SketchDataset[]): SketchDataRegistryState {
  const current = sketchDataRegistrySnapshot()
  let nextDatasets = [...current.datasets]
  let nextDisabled = [...current.disabledIds]
  for (const dataset of datasets) {
    const copy = validateSketchDataset(dataset)
    const filtered = nextDatasets.filter(item => item.id !== copy.id)
    if (filtered.length >= MAX_GLOBAL_DATASETS) {
      throw new Error(`全局数据集数量已达上限 (${MAX_GLOBAL_DATASETS})`)
    }
    nextDatasets = [...filtered, copy]
    nextDisabled = nextDisabled.filter(id => id !== copy.id)
  }
  return { datasets: nextDatasets, disabledIds: nextDisabled }
}

export function registerGlobalSketchDatasets(datasets: readonly SketchDataset[]): { saved: boolean; datasets: SketchDataset[] } {
  if (!datasets.length) return { saved: true, datasets: [] }
  const plan = planGlobalSketchDatasets(datasets)
  const saved = persistGlobalDataRegistry(plan)
  return { saved, datasets: datasets.map(dataset => validateSketchDataset(dataset)) }
}

export function registerGlobalSketchDataset(dataset: SketchDataset): { saved: boolean; dataset: SketchDataset } {
  const result = registerGlobalSketchDatasets([dataset])
  return { saved: result.saved, dataset: result.datasets[0] }
}

export function removeGlobalSketchDataset(id: string): boolean {
  datasetRevealTokens.delete(id)
  const current = sketchDataRegistrySnapshot()
  const nextDatasets = current.datasets.filter(item => item.id !== id)
  const nextDisabled = current.disabledIds.filter(item => item !== id)
  if (nextDatasets.length === current.datasets.length && nextDisabled.length === current.disabledIds.length) {
    return true
  }
  return persistGlobalDataRegistry({ datasets: nextDatasets, disabledIds: nextDisabled })
}

export function resetSketchDataRevealTokens(): void { datasetRevealTokens.clear() }
export function resetSketchDataDisabled(): boolean {
  const current = sketchDataRegistrySnapshot()
  if (!current.disabledIds.length) return !!globalDataStorage()
  return persistGlobalDataRegistry({ datasets: current.datasets, disabledIds: [] })
}

function builtinDatasetsForLocale(locale?: 'zh-CN' | 'en'): SketchDataset[] {
  return locale === 'en' ? BUILTIN_DATASETS_EN : BUILTIN_DATASETS
}

export function listSketchDatasets(
  doc: DesignDocument,
  locale?: 'zh-CN' | 'en',
  options?: { includeDisabled?: boolean },
): SketchDataset[] {
  const registry = sketchDataRegistrySnapshot()
  const disabled = options?.includeDisabled ? undefined : new Set(registry.disabledIds)
  const byId = new Map<string, SketchDataset>()
  for (const dataset of builtinDatasetsForLocale(locale)) byId.set(dataset.id, dataset)
  for (const dataset of registry.datasets) byId.set(dataset.id, dataset)
  for (const dataset of Object.values(doc.designSystem?.sketchDatasets ?? {})) byId.set(dataset.id, dataset)
  const list = [...byId.values()]
  return disabled ? list.filter(dataset => !disabled.has(dataset.id)) : list
}

function getSketchDataset(doc: DesignDocument, id: string, locale?: 'zh-CN' | 'en'): SketchDataset | undefined {
  const catalog = doc.designSystem?.sketchDatasets
  if (catalog && Object.hasOwn(catalog, id)) return catalog[id]
  const globalMatch = sketchDataRegistrySnapshot().datasets.find(dataset => dataset.id === id)
  if (globalMatch) return globalMatch
  return builtinDatasetsForLocale(locale).find(dataset => dataset.id === id)
}

function changeDataset(editor: Editor, label: string, edit: (draft: DesignDocument) => void) {
  const result = editor.change(label, edit)
  if (result.status === 'rejected') throw new Error(result.message)
}

export function registerSketchDataset(editor: Editor, dataset: SketchDataset): SketchDataset {
  return registerSketchDatasets(editor, [dataset])[0]
}

export function registerSketchDatasets(editor: Editor, datasets: readonly SketchDataset[]): SketchDataset[] {
  if (!datasets.length) return []
  const existing = editor.state.doc.designSystem?.sketchDatasets
  const seen = new Set<string>()
  for (const dataset of datasets) {
    validateSketchDatasetId(dataset)
    if (seen.has(dataset.id) || Object.hasOwn(existing ?? {}, dataset.id)) {
      throw new Error('数据集 ID 无效或已存在')
    }
    seen.add(dataset.id)
  }
  changeDataset(editor, '挂载 Sketch Data 数据集', doc => {
    const system = doc.designSystem ??= emptySystem()
    const library = system.sketchDatasets ??= {}
    for (const dataset of datasets) library[dataset.id] = cloneValue(dataset)
    if (doc.schemaVersion < 38) doc.schemaVersion = 38
  })
  return [...datasets]
}

/** Register a multi-file mount in both the document and global registry as one
 * transaction: validate everything first, then commit one document change and
 * one registry persistence so a later file failure cannot leave earlier files mounted. */
export function registerLocalSketchDatasets(editor: Editor, datasets: readonly SketchDataset[]): { saved: boolean; datasets: SketchDataset[] } {
  if (!datasets.length) return { saved: true, datasets: [] }
  const existing = editor.state.doc.designSystem?.sketchDatasets
  const seen = new Set<string>()
  for (const dataset of datasets) {
    validateSketchDatasetId(dataset)
    if (seen.has(dataset.id) || Object.hasOwn(existing ?? {}, dataset.id)) {
      throw new Error('数据集 ID 无效或已存在')
    }
    seen.add(dataset.id)
  }
  const plan = planGlobalSketchDatasets(datasets)
  changeDataset(editor, '挂载 Sketch Data 数据集', doc => {
    const system = doc.designSystem ??= emptySystem()
    const library = system.sketchDatasets ??= {}
    for (const dataset of datasets) library[dataset.id] = cloneValue(dataset)
    if (doc.schemaVersion < 38) doc.schemaVersion = 38
  })
  const saved = persistGlobalDataRegistry(plan)
  return { saved, datasets: datasets.map(dataset => cloneValue(dataset)) }
}

export function removeSketchDataset(editor: Editor, id: string): void {
  if (editor.readOnly) throw new Error(sketchDataMessage('readOnlyDocument'))
  const current = editor.authoredDocument
  const parents = editor.parentMap(current)
  const bound = Object.values(current.nodes).filter(node => node.sketchData?.datasetId === id)
  for (const node of bound) {
    if (isNodeOnProtectedPage(current, node.id, parents)) throw new Error(sketchDataMessage('protectedPage'))
    if (isEffectivelyLocked(current, node.id, parents)) throw new Error(sketchDataMessage('lockedSelection'))
  }
  if (Object.hasOwn(current.designSystem?.sketchDatasets ?? {}, id)) changeDataset(editor, '移除 Sketch Data 数据集', doc => {
    const library = doc.designSystem!.sketchDatasets!
    delete library[id]
    if (!Object.keys(library).length) delete doc.designSystem!.sketchDatasets
    for (const node of Object.values(doc.nodes)) {
      if (node.sketchData?.datasetId === id) delete node.sketchData
    }
  })
  removeGlobalSketchDataset(id)
}

export function parseTxtDataset(name: string, content: string): SketchDataset {
  const byteLen = utf8ByteLength(content)
  if (byteLen > MAX_TEXT_FILE_BYTES) throw new Error('TXT 数据集不能超过 4 MB')
  const items = content
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  if (items.length > MAX_DATASET_RECORDS) throw new Error('TXT 数据集最多支持 5000 行')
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

export type JsonDatasetOptions = {
  /** Resolve an image path relative to the JSON file into an embedded data URI. */
  resolveImagePath?: (relativePath: string) => string | undefined
}

const RELATIVE_IMAGE_EXTENSION = /\.(png|jpe?g|webp|gif|tiff?)$/i
const IMAGE_FILE_EXTENSION = /\.(png|jpe?g|webp|gif|tiff?)$/i
const IMAGE_FILE_TYPE = /^image\/(png|jpeg|webp|gif|tiff)$/i

function normalizeRelativeImagePath(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 1024 || /[\u0000-\u001f\u007f]/.test(trimmed)) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\')) return null
  const normalized = trimmed.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '')
  const parts = normalized.split('/')
  if (!parts.length || parts.some(part => !part || part === '.' || part === '..')) return null
  return normalized
}

function resolveJsonScalar(value: string, resolveImagePath?: (relativePath: string) => string | undefined): string {
  const candidate: string | undefined = value
  if (isImageDataUri(candidate)) return value
  const trimmed = value.trim()
  const looksImagePath = RELATIVE_IMAGE_EXTENSION.test(trimmed) || /^\.{1,2}\//.test(trimmed)
  if (!looksImagePath) return value
  if (!resolveImagePath) {
    throw new Error(`JSON 数据集引用的本地图片未随数据集挂载：${value}`)
  }
  const normalized = normalizeRelativeImagePath(trimmed)
  if (!normalized) throw new Error(`JSON 数据集包含不安全的本地图片路径：${value}`)
  const resolved = resolveImagePath(normalized)
  if (!isImageDataUri(resolved)) throw new Error(`JSON 数据集引用的本地图片不存在或不可用：${value}`)
  return resolved
}

function flattenDatasetRecord(
  value: Record<string, unknown>,
  resolveImagePath?: (relativePath: string) => string | undefined,
): Record<string, string> {
  const flat: Record<string, string> = {}
  const walk = (entry: unknown, prefix: string, depth: number) => {
    // The source file is already bounded to 4 MB; scalar strings may carry
    // embedded base64 images well above 100 KB and must not drop the record.
    if (depth > 8) return
    if (Array.isArray(entry)) {
      const scalars = entry.filter(item => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')
      if (scalars.length && prefix) {
        flat[prefix] = scalars.map(item =>
          typeof item === 'string' ? resolveJsonScalar(item, resolveImagePath) : String(item),
        ).join(', ')
      }
      return
    }
    if (entry && typeof entry === 'object') {
      for (const [key, nested] of Object.entries(entry as Record<string, unknown>)) {
        if (!key || key.length > 200 || FORBIDDEN_KEYS.has(key) || key.startsWith('__')) continue
        walk(nested, prefix ? `${prefix}.${key}` : key, depth + 1)
      }
      return
    }
    if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') {
      if (prefix) flat[prefix] = typeof entry === 'string' ? resolveJsonScalar(entry, resolveImagePath) : String(entry)
    }
  }
  walk(value, '', 0)
  return flat
}

export function parseJsonDataset(name: string, content: string, options: JsonDatasetOptions = {}): SketchDataset {
  const byteLen = utf8ByteLength(content)
  if (byteLen > MAX_TEXT_FILE_BYTES) throw new Error('JSON 数据集不能超过 4 MB')
  let parsed: unknown
  try {
    // UTF-8 BOM is valid JSON file metadata, not a syntax error.
    parsed = JSON.parse(content.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('JSON 数据集语法无效')
  }
  assertSafeJsonObject(parsed)
  const arrays = parsed && typeof parsed === 'object'
    ? Object.values(parsed as Record<string, unknown>).filter((value): value is unknown[] => Array.isArray(value))
    : []
  const rawList: unknown[] | undefined = Array.isArray(parsed)
    ? parsed
    // A single root object is one record. With multiple arrays pick the largest
    // instead of silently taking the first one (e.g. tags before users).
    : parsed && typeof parsed === 'object'
      ? arrays.length
        ? arrays.reduce((largest, current) => current.length > largest.length ? current : largest)
        : [parsed]
      : undefined
  if (!rawList?.length) throw new Error('JSON 数据集需要非空数组或对象')
  if (rawList.length > MAX_DATASET_RECORDS) throw new Error('JSON 数据集最多支持 5000 条记录')
  const bounded = rawList
  const { resolveImagePath } = options
  if (bounded.every(item => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')) {
    const items = bounded
      .map(item => typeof item === 'string' ? resolveJsonScalar(item, resolveImagePath) : String(item))
      .filter(Boolean)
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
    const flat = flattenDatasetRecord(row as Record<string, unknown>, resolveImagePath)
    for (const key of Object.keys(flat)) fieldSet.add(key)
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

function detectImageMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | 'image/tiff' | null {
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
  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return 'image/gif'
  }
  if (bytes.length >= 8 &&
    ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
      (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))) {
    return 'image/tiff'
  }
  return null
}

function isLocalImageFile(file: File): boolean {
  return IMAGE_FILE_EXTENSION.test(file.name) || IMAGE_FILE_TYPE.test(file.type)
}

function fileRelativePath(file: File): string {
  const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath
  return relative && relative.length ? relative : file.name
}

async function encodeLocalImageFiles(files: Iterable<File>): Promise<Array<{ relativePath: string; dataUri: string }>> {
  const list = [...files].filter(isLocalImageFile)
  if (list.length > MAX_IMAGE_COUNT) throw new Error('图片数据集最多支持 128 张图片')
  if (!list.length) throw new Error('未找到支持的本地图片文件（支持 PNG / JPEG / WebP / GIF / TIFF）')
  let encodedBytes = 0
  for (const file of list) {
    if (file.size > MAX_IMAGE_FILE_BYTES) throw new Error(`图片文件 ${file.name} 超过 8 MB 上限`)
    encodedBytes += 4 * Math.ceil(file.size / 3) + 64
  }
  if (encodedBytes > SKETCH_DATA_CATALOG_BYTES) throw new Error('图片数据集超过 64 MiB 文档资源上限')
  const entries: Array<{ relativePath: string; dataUri: string }> = []
  for (const file of list) {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const mime = detectImageMime(bytes)
    if (!mime) throw new Error(`图片文件 ${file.name} 头签名不是有效的 PNG/JPEG/WebP/GIF/TIFF`)
    // Magic bytes alone admit truncated JPEGs that crash the kernel rasterizer.
    // Decode once in the browser when the API is available. TIFF is checked by
    // its header here because Chromium's ImageBitmap decoder has no TIFF codec.
    if (mime !== 'image/tiff' && typeof createImageBitmap === 'function') {
      let bitmap: ImageBitmap | undefined
      try {
        bitmap = await createImageBitmap(new Blob([bytes], { type: mime }))
        if (!(bitmap.width > 0 && bitmap.height > 0)) throw new Error('empty')
      } catch {
        throw new Error(`图片文件 ${file.name} 无法解码`)
      } finally { bitmap?.close?.() }
    }
    entries.push({ relativePath: fileRelativePath(file), dataUri: `data:${mime};base64,${bytesToBase64(bytes)}` })
  }
  return entries
}

export async function mountLocalImageFiles(name: string, files: Iterable<File>): Promise<SketchDataset> {
  const entries = await encodeLocalImageFiles(files)
  return {
    id: `img-${uid()}`,
    name: name.trim() || '本地图片目录',
    kind: 'images',
    items: entries.map(entry => entry.dataUri),
  }
}

export async function mountLocalDataFile(file: File, companionFiles: Iterable<File> = []): Promise<SketchDataset> {
  if (file.size > MAX_TEXT_FILE_BYTES) throw new Error('数据文件不能超过 4 MB')
  const text = await file.text()
  if (!/\.json$/i.test(file.name)) return parseTxtDataset(file.name, text)
  const companions = [...companionFiles].filter(isLocalImageFile)
  const imageMap = new Map<string, string>()
  if (companions.length) {
    const jsonPath = fileRelativePath(file).replaceAll('\\', '/').replace(/^(?:\.\/)+/, '')
    const jsonDir = jsonPath.includes('/') ? jsonPath.slice(0, jsonPath.lastIndexOf('/')) : ''
    for (const entry of await encodeLocalImageFiles(companions)) {
      const relative = entry.relativePath.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '')
      imageMap.set(relative, entry.dataUri)
      if (jsonDir && relative.startsWith(`${jsonDir}/`)) {
        imageMap.set(relative.slice(jsonDir.length + 1), entry.dataUri)
      }
    }
  }
  return parseJsonDataset(file.name, text, imageMap.size
    ? { resolveImagePath: relativePath => imageMap.get(relativePath) }
    : {})
}

/** Mount every TXT/JSON data file in a picked local folder, resolving JSON
 * relative image paths against sibling images in the same picked folder. */
export async function mountLocalDataFiles(files: Iterable<File>): Promise<SketchDataset[]> {
  const all = [...files]
  const dataFiles = all.filter(file => /\.(json|txt)$/i.test(file.name))
  if (!dataFiles.length) throw new Error('未找到支持的本地数据文件（支持 TXT / JSON）')
  const datasets: SketchDataset[] = []
  for (const file of dataFiles) {
    datasets.push(await mountLocalDataFile(file, all))
  }
  return datasets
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
  return typeof value === 'string' && /^data:image\/(png|jpeg|webp|gif|tiff);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
}

function clampTextRuns(node: DesignNode) {
  if (!node.textRuns?.length) {
    remapTextRunBindings(node, [])
    return
  }
  const text = node.text
  const snapDown = graphemeBoundarySnapDown(text)
  const kept: NonNullable<DesignNode['textRuns']> = []
  const origins: number[] = []
  for (let i = 0; i < node.textRuns.length; i++) {
    const r = node.textRuns[i]
    const start = snapDown(r.start)
    const end = snapDown(r.end)
    if (start < end) {
      kept.push({ ...r, start, end })
      origins.push(i)
    }
  }
  if (kept.length) node.textRuns = kept
  else delete node.textRuns
  remapTextRunBindings(node, origins)
}

function applyTextDataToNode(node: DesignNode, value: string) {
  node.text = value
  unbindNodeProperties(node, ['text'])
  clampTextRuns(node)
}

function findTopmostImageFillIndex(fills: readonly Paint[]): number {
  for (let i = fills.length - 1; i >= 0; i--) {
    if (fills[i].kind === 'image' && fills[i].visible !== false) return i
  }
  for (let i = fills.length - 1; i >= 0; i--) {
    if (fills[i].kind === 'image') return i
  }
  return -1
}

function nextSequentialCursor(startCursor: number, count: number, poolSize: number): number {
  if (poolSize <= 1) return 0
  const step = count % poolSize || 1
  return (startCursor + step) % poolSize
}

function asPlainRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function removeOverrideBinding(fields: Record<string, unknown> | undefined, bindingPath: string): void {
  const raw = fields?.bindings
  if (!fields || !raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const existing = raw as Record<string, string>
  if (!Object.hasOwn(existing, bindingPath)) return
  const next = { ...existing }
  delete next[bindingPath]
  if (Object.keys(next).length) fields.bindings = next
  else delete fields.bindings
}

function reconcileOverrideTextRuns(
  nextOverride: Record<string, unknown>,
  value: string,
  sourceNode: DesignNode,
): void {
  const hasOverrideRuns = Object.hasOwn(nextOverride, 'textRuns')
  const rawRuns = hasOverrideRuns ? nextOverride.textRuns : sourceNode.textRuns
  const runs = Array.isArray(rawRuns) ? (rawRuns as NonNullable<DesignNode['textRuns']>) : undefined
  const snapDown = graphemeBoundarySnapDown(value)
  const kept: NonNullable<DesignNode['textRuns']> = []
  const origins: number[] = []
  if (runs?.length) {
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]
      if (!r || typeof r !== 'object') continue
      const start = snapDown(r.start)
      const end = snapDown(r.end)
      if (start < end) {
        kept.push({ ...r, start, end })
        origins.push(i)
      }
    }
  }
  if (hasOverrideRuns) {
    if (kept.length) nextOverride.textRuns = kept
    else if (sourceNode.textRuns?.length) nextOverride.textRuns = []
    else delete nextOverride.textRuns
  } else if (sourceNode.textRuns?.length) {
    const unchanged = kept.length === sourceNode.textRuns.length &&
      kept.every((r, i) => r.start === sourceNode.textRuns?.[i]?.start && r.end === sourceNode.textRuns?.[i]?.end)
    if (!unchanged) nextOverride.textRuns = kept
  }
  const rawBindings = asPlainRecord(nextOverride.bindings)
  if (rawBindings) {
    const scratch = { bindings: { ...(rawBindings as Record<string, string>) } } as DesignNode
    remapTextRunBindings(scratch, origins)
    if (scratch.bindings && Object.keys(scratch.bindings).length) nextOverride.bindings = scratch.bindings
    else delete nextOverride.bindings
  }
}

function applyImageFillToNode(doc: DesignDocument, node: DesignNode, dataUrl: string) {
  const uiMode = interfacePreference.getSnapshot().uiMode
  const detachFigmaFillStyle = uiMode === 'figma' && !!node.styleRefs?.fills
  const existingIdx = findTopmostImageFillIndex(node.fills)
  if (existingIdx >= 0) {
    // A dataset image must not keep a previous video fill or the old image
    // crop matrix; both make the kernel reject the paint.
    const { video: _video, videoSettings: _videoSettings, transform: _transform, tile: _tile, adjust: _adjust, mesh: _mesh, ...clean } = node.fills[existingIdx]
    node.fills[existingIdx] = { ...clean, kind: 'image', image: dataUrl, fit: 'cover', visible: true }
  } else {
    const imgPaint = paint('#ffffff', 'image')
    imgPaint.image = dataUrl
    imgPaint.fit = 'cover'
    if (detachFigmaFillStyle) {
      node.fills = [imgPaint]
      if (node.bindings) {
        for (const key of Object.keys(node.bindings)) {
          if (key.startsWith('fills.')) delete node.bindings[key]
        }
        if (!Object.keys(node.bindings).length) delete node.bindings
      }
    } else {
      node.fills = [...node.fills, imgPaint]
    }
  }
  if (node.styleRefs?.fills) {
    if (uiMode === 'figma') {
      delete node.styleRefs.fills
      if (!Object.keys(node.styleRefs).length) delete node.styleRefs
      delete node.sketchLayerStyleOverridden
    } else {
      node.sketchLayerStyleOverridden = true
      if (doc.schemaVersion < 26) doc.schemaVersion = 26 as typeof doc.schemaVersion
    }
  }
}

type TemplateTextTarget = {
  key: string
  name: string
  propId?: string
  propOwnerKey?: string
  sourceRoots: DesignNode[]
  sourceNode: DesignNode
}
type TemplateImageTarget = {
  key: string
  name: string
  sourceRoots: DesignNode[]
  sourceNode: DesignNode
}

function fieldNameCandidates(field: string): string[] {
  const key = field.trim().toLowerCase()
  if (!key) return []
  const leaf = key.slice(key.lastIndexOf('.') + 1)
  return leaf && leaf !== key ? [key, leaf] : [key]
}

function fieldMatchesLayer(field: string, layerName: string): boolean {
  const name = layerName.trim().toLowerCase()
  if (!name) return false
  return fieldNameCandidates(field).some(candidate => candidate === name)
}

function fieldContainsLayer(field: string, layerName: string): boolean {
  const name = layerName.trim().toLowerCase()
  if (!name) return false
  return fieldNameCandidates(field).some(candidate => name.includes(candidate))
}

function fieldExcludedBy(field: string, excludeField?: string): boolean {
  if (!excludeField) return false
  const excluded = excludeField.trim().toLowerCase()
  if (!excluded) return false
  return fieldNameCandidates(field).includes(excluded)
}

function collectTemplateTargets(
  doc: DesignDocument,
  componentId: string,
  instance?: ComponentInstance,
): {
  textLayers: TemplateTextTarget[]
  imageLayers: TemplateImageTarget[]
} {
  const root = doc.nodes[componentId]
  const textLayers: TemplateTextTarget[] = []
  const imageLayers: TemplateImageTarget[] = []
  if (!root?.component) return { textLayers, imageLayers }
  const propertiesFor = (componentRoot: DesignNode) => {
    const textPropsByTarget = new Map<string, string>()
    const swapPropsByTarget = new Map<string, { propId: string; defaultValue: string }>()
    for (const [propId, prop] of Object.entries(effectiveComponentProperties(doc, componentRoot.id))) {
      if (prop.unbound) continue
      const targets = [prop.targetKey, ...(prop.alsoTargets ?? []), ...(prop.variantTargets?.[componentRoot.id] ?? [])]
      if (prop.kind === 'text') {
        for (const targetKey of targets) {
          if (targetKey) textPropsByTarget.set(targetKey, propId)
        }
      } else if (prop.kind === 'instance-swap' && typeof prop.defaultValue === 'string') {
        for (const targetKey of targets) {
          if (targetKey) swapPropsByTarget.set(targetKey, { propId, defaultValue: prop.defaultValue })
        }
      }
    }
    return { textPropsByTarget, swapPropsByTarget }
  }
  const visitComponent = (
    componentRoot: DesignNode,
    prefix: string,
    stack: Set<string>,
    roots: DesignNode[],
    currentPropValues: Record<string, unknown>,
    inheritedOverrides: Record<string, Record<string, unknown>>,
  ) => {
    const { textPropsByTarget, swapPropsByTarget } = propertiesFor(componentRoot)
    const walk = (parentId: string) => {
      const parent = doc.nodes[parentId]
      if (!parent) return
      for (const childId of parent.children) {
        const child = doc.nodes[childId]
        if (!child || child.instanceOrigin) continue
        const localKey = child.componentKey || child.id
        const key = prefix ? `${prefix}/${localKey}` : localKey
        if (child.kind === 'text') {
          textLayers.push({
            key, name: child.name,
            propId: textPropsByTarget.get(localKey) ?? textPropsByTarget.get(child.id) ?? (!prefix ? textPropsByTarget.get(key) : undefined),
            ...(prefix ? { propOwnerKey: prefix } : {}),
            sourceRoots: roots, sourceNode: child,
          })
        } else if (!child.instance && ['rectangle', 'ellipse', 'polygon', 'star', 'frame', 'group', 'vector'].includes(child.kind)) {
          if (child.fills.some(fill => fill.kind === 'image') || /avatar|photo|image|cover|thumb|头像|封面|图/i.test(child.name)) {
            imageLayers.push({ key, name: child.name, sourceRoots: roots, sourceNode: child })
          }
        }
        if (child.instance) {
          let nestedCompId = child.instance.componentId
          const swapProp = swapPropsByTarget.get(localKey) ?? swapPropsByTarget.get(child.id)
          if (swapProp) {
            const rawVal = currentPropValues[swapProp.propId]
            const candidate = typeof rawVal === 'string' ? rawVal : swapProp.defaultValue
            if (typeof candidate === 'string' && doc.nodes[candidate]?.component) nestedCompId = candidate
          }
          const inheritedSwap = inheritedOverrides[localKey]?.swapComponent
          if (typeof inheritedSwap === 'string' && doc.nodes[inheritedSwap]?.component) {
            nestedCompId = inheritedSwap
          }
          const instanceSwap = instance?.overrides[key]?.swapComponent
          if (typeof instanceSwap === 'string' && doc.nodes[instanceSwap]?.component) {
            nestedCompId = instanceSwap
          }
          const nested = doc.nodes[nestedCompId]
          if (nested?.component && !stack.has(nested.id) && stack.size < 32) {
            const next = new Set(stack)
            next.add(nested.id)
            const sameMaster = nestedCompId === child.instance.componentId
            const nextPropValues: Record<string, unknown> = {
              ...(sameMaster ? child.instance.propertyValues : {}),
              ...(sameMaster ? (asPlainRecord(child.instance.overrides.$root?.propertyValues) ?? {}) : {}),
              ...(asPlainRecord(inheritedOverrides[localKey]?.propertyValues) ?? {}),
              ...(asPlainRecord(instance?.overrides[key]?.propertyValues) ?? {}),
            }
            const nextInherited: Record<string, Record<string, unknown>> = {}
            if (sameMaster) {
              for (const [k, v] of Object.entries(child.instance.overrides)) {
                nextInherited[k] = { ...v }
              }
            }
            const subHead = `${localKey}/`
            for (const [k, v] of Object.entries(inheritedOverrides)) {
              if (!k.startsWith(subHead)) continue
              const rel = k.slice(subHead.length)
              nextInherited[rel] = { ...nextInherited[rel], ...v }
            }
            visitComponent(nested, key, next, [...roots, nested], nextPropValues, nextInherited)
          }
        } else {
          walk(child.id)
        }
      }
    }
    walk(componentRoot.id)
  }
  const rootPropValues: Record<string, unknown> = {
    ...(instance?.propertyValues ?? {}),
    ...(asPlainRecord(instance?.overrides.$root?.propertyValues) ?? {}),
  }
  visitComponent(root, '', new Set([root.id]), [root], rootPropValues, {})
  return { textLayers, imageLayers }
}

function matchRecordFieldKeyForLayer(record: Record<string, string>, layerName: string, excludeField?: string): string | undefined {
  const lower = layerName.trim().toLowerCase()
  if (!lower) return undefined
  for (const k of Object.keys(record)) {
    if (fieldExcludedBy(k, excludeField)) continue
    if (fieldMatchesLayer(k, lower)) return k
  }
  for (const k of Object.keys(record)) {
    if (fieldExcludedBy(k, excludeField)) continue
    if (fieldContainsLayer(k, lower)) return k
  }
  return undefined
}

function matchRecordFieldForLayer(record: Record<string, string>, layerName: string, excludeField?: string): string | undefined {
  const key = matchRecordFieldKeyForLayer(record, layerName, excludeField)
  return key !== undefined ? record[key] : undefined
}

function imageFillStack(base: readonly Paint[] | undefined, dataUrl: string): Paint[] {
  const fills = cloneValue((base ?? []) as Paint[])
  const existingIdx = findTopmostImageFillIndex(fills)
  if (existingIdx >= 0) {
    const { video: _video, videoSettings: _videoSettings, transform: _transform, tile: _tile, adjust: _adjust, mesh: _mesh, ...clean } = fills[existingIdx]
    fills[existingIdx] = { ...clean, kind: 'image', image: dataUrl, fit: 'cover', visible: true }
  } else {
    const imgPaint = paint('#ffffff', 'image')
    imgPaint.image = dataUrl
    imgPaint.fit = 'cover'
    fills.push(imgPaint)
  }
  return fills
}

function targetFieldDisabled(doc: DesignDocument, target: { sourceRoots: DesignNode[]; sourceNode: DesignNode }, field: string) {
  return target.sourceRoots.some(root => sketchSourceDisabledFields(doc, root, target.sourceNode.id).has(field))
}

function applyDatasetItemToNode(
  doc: DesignDocument,
  target: DesignNode,
  dataset: SketchDataset,
  pickIndex: number,
  parents: ReadonlyMap<string,string>,
  explicitField?: string,
): boolean {
  const record = dataset.records?.[pickIndex % (dataset.records.length || 1)]
  if (explicitField && record && (!Object.hasOwn(record,explicitField) || typeof record[explicitField] !== 'string')) return false
  const rawItem = record && explicitField
    ? record[explicitField]
    : dataset.items[pickIndex % dataset.items.length]

  if (target.instance && !target.instanceOrigin) {
    const instance = target.instance
    const slots = collectTemplateTargets(doc, instance.componentId, instance)
    // A materialized child may be locked independently of its master.
    const members = new Map<string, DesignNode>()
    const pending = [...target.children]
    while (pending.length) {
      const id = pending.pop()
      const child = id && doc.nodes[id]
      if (!child || child.instanceOrigin?.owner !== target.id || members.has(child.instanceOrigin.key)) continue
      members.set(child.instanceOrigin.key, child)
      for (const nested of child.children) pending.push(nested)
    }
    const editable = (slot: TemplateTextTarget | TemplateImageTarget) => {
      const layer = members.get(slot.key)
      return !isEffectivelyLocked(doc,slot.sourceNode.id,parents) && (!layer || !isEffectivelyLocked(doc,layer.id,parents))
    }
    const textLayers = slots.textLayers.filter(editable), imageLayers = slots.imageLayers.filter(editable)
    const overrides = instance.overrides
    const setText = (layer: TemplateTextTarget, value: string | undefined) => {
      if (value === undefined || isImageDataUri(value) || targetFieldDisabled(doc, layer, 'stringValue')) return false
      const nextOverride: Record<string, unknown> = { ...overrides[layer.key], text: value }
      removeOverrideBinding(nextOverride, 'text')
      reconcileOverrideTextRuns(nextOverride, value, layer.sourceNode)
      overrides[layer.key] = nextOverride
      if (layer.propId) {
        const propBindingPath = componentPropertyBindingPath(layer.propId)
        if (layer.propOwnerKey) {
          const ownerOverride: Record<string, unknown> = { ...(overrides[layer.propOwnerKey] ?? {}) }
          const existingPropValues = asPlainRecord(ownerOverride.propertyValues)
          ownerOverride.propertyValues = { ...(existingPropValues ?? {}), [layer.propId]: value }
          removeOverrideBinding(ownerOverride, propBindingPath)
          overrides[layer.propOwnerKey] = ownerOverride
        } else {
          instance.propertyValues[layer.propId] = value
          unbindNodeProperties(target, [propBindingPath])
          if (overrides.$root) {
            const rootOverride: Record<string, unknown> = { ...overrides.$root }
            removeOverrideBinding(rootOverride, propBindingPath)
            if (Object.keys(rootOverride).length) overrides.$root = rootOverride
            else delete overrides.$root
          }
        }
      }
      return true
    }
    const setImage = (layer: TemplateImageTarget, dataUrl: string | undefined) => {
      if (!isImageDataUri(dataUrl) || targetFieldDisabled(doc, layer, 'image')) return false
      const existing = overrides[layer.key]
      const seed = Array.isArray(existing?.fills) ? existing.fills as Paint[] : layer.sourceNode.fills
      const materialized = members.get(layer.key)
      const overrideStyleRefs = existing && Object.hasOwn(existing, 'styleRefs')
        ? existing.styleRefs as Record<string, string> | null | undefined
        : undefined
      const hasFillStyleRef = !!(
        overrideStyleRefs !== undefined
          ? overrideStyleRefs?.fills
          : (materialized?.styleRefs?.fills ?? layer.sourceNode.styleRefs?.fills)
      )
      const fields: Record<string, unknown> = { ...existing, fills: imageFillStack(seed, dataUrl) }
      if (hasFillStyleRef && interfacePreference.getSnapshot().uiMode === 'figma') {
        const refs = { ...(overrideStyleRefs ?? materialized?.styleRefs ?? layer.sourceNode.styleRefs) }
        delete refs.fills
        fields.styleRefs = refs
        delete fields.sketchLayerStyleOverridden
      } else if (hasFillStyleRef) {
        fields.sketchLayerStyleOverridden = true
        if (doc.schemaVersion < 26) doc.schemaVersion = 26 as typeof doc.schemaVersion
      }
      overrides[layer.key] = fields
      return true
    }
    const explicitValue = explicitField ? record?.[explicitField] : rawItem
    if (dataset.kind === 'images' || isImageDataUri(rawItem) || isImageDataUri(explicitValue)) {
      const uri = isImageDataUri(explicitValue) ? explicitValue : rawItem
      const candidates = imageLayers.filter(layer => !targetFieldDisabled(doc, layer, 'image'))
      const named = explicitField && slots.imageLayers.find(layer =>
        fieldMatchesLayer(explicitField, layer.name) || fieldContainsLayer(explicitField, layer.name))
      if (named) return candidates.includes(named) && setImage(named, uri)
      return candidates[0] ? setImage(candidates[0], uri) : false
    }
    let changed = false
    if (!record) {
      const primary = textLayers.find(layer => !targetFieldDisabled(doc, layer, 'stringValue'))
      if (primary && rawItem !== undefined) {
        if (setText(primary, rawItem)) changed = true
      }
      return changed
    }
    const assigned = new Set<string>()
    if (explicitField) {
      const value = record[explicitField]
      if (value !== undefined && !isImageDataUri(value)) {
        const candidates = textLayers.filter(layer => !targetFieldDisabled(doc, layer, 'stringValue'))
        const named = slots.textLayers.find(layer => fieldMatchesLayer(explicitField, layer.name))
          ?? slots.textLayers.find(layer => fieldContainsLayer(explicitField, layer.name))
        if (named) return candidates.includes(named) && setText(named, value)
        const primary = candidates[0]
        if (primary && setText(primary, value)) {
          assigned.add(primary.key)
          changed = true
        }
      }
    } else if (dataset.kind === 'text') {
      // Unmapped structured records must not overwrite static instance labels.
      const primary = textLayers.find(layer => !targetFieldDisabled(doc, layer, 'stringValue'))
      if (primary && rawItem !== undefined && setText(primary, rawItem)) changed = true
    }
    for (const layer of textLayers) {
      if (assigned.has(layer.key)) continue
      const matched = matchRecordFieldForLayer(record, layer.name, explicitField)
      if (matched !== undefined && !isImageDataUri(matched) && setText(layer, matched)) changed = true
    }
    for (const layer of imageLayers) {
      const matched = matchRecordFieldForLayer(record, layer.name, explicitField)
      if (isImageDataUri(matched) && setImage(layer, matched)) changed = true
      else if (explicitField && fieldMatchesLayer(explicitField, layer.name) && isImageDataUri(record[explicitField])) {
        if (setImage(layer, record[explicitField])) changed = true
      }
    }
    if (!changed && !explicitField && dataset.kind === 'text' && rawItem !== undefined && !isImageDataUri(rawItem)) {
      const primary = textLayers.find(layer => !targetFieldDisabled(doc, layer, 'stringValue'))
      if (primary && setText(primary, rawItem)) changed = true
    }
    return changed
  }

  if (target.kind === 'text') {
    if (dataset.kind === 'images' || isImageDataUri(rawItem)) return false
    const value = record && !explicitField
      ? (matchRecordFieldForLayer(record, target.name) ?? rawItem)
      : rawItem
    if (value === undefined) return false
    applyTextDataToNode(target, value)
    return true
  }

  if (['rectangle', 'ellipse', 'polygon', 'star', 'frame', 'group', 'vector'].includes(target.kind)) {
    // Containers fill their card slots first. Writing the record's avatar
    // image onto the frame itself made every child fill dead code.
    if (!record && isImageDataUri(rawItem) && target.children.length) {
      const slots: DesignNode[] = []
      const instances: DesignNode[] = []
      const collect = (id: string) => {
        const child = doc.nodes[id]
        if (!child || child.locked || child.instanceOrigin) return
        if (child.instance) {
          instances.push(child)
          return
        }
        if (['rectangle', 'ellipse', 'polygon', 'star', 'vector'].includes(child.kind)) slots.push(child)
        child.children.forEach(collect)
      }
      target.children.forEach(collect)
      const slot = slots.find(layer => layer.fills.some(fill => fill.kind === 'image'))
        ?? slots.find(layer => /avatar|photo|image|cover|thumb|头像|封面|图片/i.test(layer.name))
        ?? (slots.length === 1 && !instances.length ? slots[0] : undefined)
      if (slot) {
        applyImageFillToNode(doc, slot, rawItem)
        return true
      }
      for (const inst of instances) {
        if (applyDatasetItemToNode(doc, inst, dataset, pickIndex, parents, explicitField)) return true
      }
      return false
    }
    if (record && target.children.length > 0) {
      let childChanged = false
      const textChildren: DesignNode[] = []
      const imageChildren: DesignNode[] = []
      const instanceChildren: DesignNode[] = []
      const collect = (id: string) => {
        const ch = doc.nodes[id]
        if (!ch || ch.instanceOrigin || ch.locked) return
        if (ch.instance) {
          instanceChildren.push(ch)
          return
        }
        if (ch.kind === 'text') textChildren.push(ch)
        else if (['rectangle', 'ellipse', 'polygon', 'star', 'frame', 'group', 'vector'].includes(ch.kind)) {
          if (ch.fills.some(fill => fill.kind === 'image') || /avatar|photo|image|cover|thumb|头像|封面|图/i.test(ch.name)) imageChildren.push(ch)
        }
        ch.children.forEach(collect)
      }
      target.children.forEach(collect)
      const explicitValue = explicitField ? record[explicitField] : undefined
      if (explicitField && isImageDataUri(explicitValue)) {
        const named = imageChildren.find(ch => fieldMatchesLayer(explicitField, ch.name))
          ?? imageChildren.find(ch => fieldContainsLayer(explicitField, ch.name))
        if (named) {
          applyImageFillToNode(doc, named, explicitValue)
          return true
        }
      }
      const assigned = new Set<string>()
      if (explicitField && explicitValue !== undefined && !isImageDataUri(explicitValue)) {
        const named = textChildren.find(ch => fieldMatchesLayer(explicitField, ch.name))
          ?? textChildren.find(ch => fieldContainsLayer(explicitField, ch.name))
        if (named) {
          applyTextDataToNode(named, explicitValue)
          return true
        }
        // An unmatched field on a card is the legacy primary label plus
        // automatic companion fields. Named slots above are isolated.
        const primary = textChildren[0]
        if (primary) {
          applyTextDataToNode(primary, explicitValue)
          assigned.add(primary.id)
          childChanged = true
        }
      }
      for (const ch of textChildren) {
        if (assigned.has(ch.id)) continue
        const val = matchRecordFieldForLayer(record, ch.name, explicitField)
        if (val !== undefined && !isImageDataUri(val)) {
          applyTextDataToNode(ch, val)
          childChanged = true
        }
      }
      for (const ch of imageChildren) {
        const viaName = matchRecordFieldForLayer(record, ch.name)
        const viaExplicit = explicitField && fieldMatchesLayer(explicitField, ch.name) ? record[explicitField] : undefined
        const imgVal = isImageDataUri(viaName) ? viaName : viaExplicit
        if (isImageDataUri(imgVal)) {
          applyImageFillToNode(doc, ch, imgVal)
          childChanged = true
        }
      }
      for (const inst of instanceChildren) {
        if (applyDatasetItemToNode(doc, inst, dataset, pickIndex, parents, explicitField)) {
          childChanged = true
        } else if (!explicitField) {
          const instField = matchRecordFieldKeyForLayer(record, inst.name)
          if (instField && applyDatasetItemToNode(doc, inst, dataset, pickIndex, parents, instField)) {
            childChanged = true
          }
        }
      }
      if (childChanged) return true
    }
    // A container that matched none of its children must fail rather than
    // painting an invisible/group-level image fill onto the container itself.
    if (target.children.length > 0) return false
    const imgCandidate = isImageDataUri(rawItem)
      ? rawItem
      : record
        ? Object.values(record).find(isImageDataUri)
        : undefined
    if (imgCandidate) {
      applyImageFillToNode(doc, target, imgCandidate)
      return true
    }
  }
  return false
}

function selectionHasLockedTarget(doc: DesignDocument, rawIds: readonly string[], parents: ReadonlyMap<string, string>): boolean {
  return rawIds.some(id => !!doc.nodes[id] && isEffectivelyLocked(doc, id, parents))
}

function selectionHasProtectedTarget(doc: DesignDocument, pageId: string, rawIds: readonly string[], parents: ReadonlyMap<string, string>): boolean {
  if (isProtectedPage(doc, pageId)) return true
  return rawIds.some(id => !!doc.nodes[id] && isNodeOnProtectedPage(doc, id, parents))
}

function orderedTargetIds(doc: DesignDocument, pageId: string, rawIds: string[]): string[] {
  if (isProtectedPage(doc, pageId)) return []
  const parents = allParents(doc)
  const entries = new Map(scene(doc, pageId).map(e => [e.id, e.bounds]))
  return [...new Set(rawIds)]
    .filter(id =>
      entries.has(id) &&
      !doc.nodes[id].instanceOrigin &&
      !isNodeOnProtectedPage(doc, id, parents) &&
      interactivePath(doc, pageId, id, false, parents).length > 0,
    )
    .sort((a, b) => {
      const ba = entries.get(a)
      const bb = entries.get(b)
      if (!ba || !bb) return 0
      if (Math.abs(ba.y - bb.y) > 4) return ba.y - bb.y
      return ba.x - bb.x
    })
}

const SKETCH_DATA_MESSAGES = Object.freeze({
  readOnlyDocument: { 'zh-CN': '只读文档无法修改 Sketch Data', en: 'Cannot modify Sketch Data in a read-only document' },
  protectedPage: { 'zh-CN': '受保护页面或外部组件库页面不允许修改 Sketch Data', en: 'Cannot modify Sketch Data on a protected or external library page' },
  lockedSelection: { 'zh-CN': '所选图层包含已锁定图层，无法填充或修改数据', en: 'Selection contains a locked layer and cannot be updated with data' },
  datasetNotFound: { 'zh-CN': '未找到指定的本地数据集', en: 'The specified local dataset was not found' },
  selectEditableTargets: { 'zh-CN': '请先选择需要填充的文本、形状或组件实例图层', en: 'Select an editable text, shape, or component instance layer first' },
  incompatibleSelection: {
    'zh-CN': '所选图层类型与当前数据集不匹配（文本数据集需选择文本/组件实例，图片数据集需选择形状/头像或含图片槽位的实例）',
    en: 'Selected layers are not compatible with this dataset (choose text or component instances for text data, or shapes/image slots for image data)',
  },
  emptyDataset: { 'zh-CN': '数据集为空', en: 'Dataset is empty' },
  noJsonFields: { 'zh-CN': 'JSON 数据记录没有可用字段', en: 'JSON record contains no usable fields' },
  noTextItems: { 'zh-CN': '数据集没有可用文本项', en: 'Dataset contains no usable text items' },
  noImageItems: { 'zh-CN': '数据集没有可用图像项', en: 'Dataset contains no usable image items' },
  pageUnavailable: { 'zh-CN': '当前页面不可用', en: 'Current page is unavailable' },
  selectBoundTargets: { 'zh-CN': '请先选择已绑定数据的可编辑图层', en: 'Select an editable layer bound to data first' },
  noBoundTargets: { 'zh-CN': '当前没有已绑定 Sketch Data 的图层可刷新', en: 'No layers bound to Sketch Data are available to refresh' },
  missingBoundDataset: { 'zh-CN': '缺少绑定的数据集', en: 'Bound dataset is missing' },
  invalidOverrideTarget: { 'zh-CN': '请选择一个可覆盖的组件实例图层', en: 'Select an overridable component instance layer' },
  lockedOverrideTarget: { 'zh-CN': '所选实例图层或其父级已锁定', en: 'The selected instance layer or its parent is locked' },
  disabledTextOverride: { 'zh-CN': '此文本已禁用覆盖', en: 'This text override is disabled' },
  disabledImageOverride: { 'zh-CN': '此图片已禁用覆盖', en: 'This image override is disabled' },
  overrideNotApplied: { 'zh-CN': '无法应用实例覆盖', en: 'Could not apply instance override' },
})

function sketchDataMessage(key: keyof typeof SKETCH_DATA_MESSAGES, locale?: 'zh-CN' | 'en'): string {
  return SKETCH_DATA_MESSAGES[key][locale ?? interfacePreference.getSnapshot().locale]
}

export function canPopulateSketchDataSelection(editor: Editor): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const { doc, page, selection } = editor.state
  if (!selection.length || isProtectedPage(doc, page)) return false
  const parents = editor.parentMap(doc)
  if (selectionHasLockedTarget(doc, selection, parents) || selectionHasProtectedTarget(doc, page, selection, parents)) return false
  return orderedTargetIds(doc, page, selection).length > 0
}

export function populateSketchData(
  editor: Editor,
  options: {
    datasetId: string
    targetIds?: string[]
    order?: SketchDataOrder
    field?: string
    seed?: number
    locale?: 'zh-CN' | 'en'
  },
): { populated: number; dataset: SketchDataset } {
  if (editor.readOnly) throw new Error(sketchDataMessage('readOnlyDocument', options.locale))
  const pageId = editor.state.page
  const requestedIds = options.targetIds !== undefined ? options.targetIds : editor.state.selection
  const parents = editor.parentMap(editor.state.doc)
  if (selectionHasProtectedTarget(editor.state.doc, pageId, requestedIds, parents)) {
    throw new Error(sketchDataMessage('protectedPage', options.locale))
  }
  if (selectionHasLockedTarget(editor.state.doc, requestedIds, parents)) {
    throw new Error(sketchDataMessage('lockedSelection', options.locale))
  }
  const dataset = getSketchDataset(editor.state.doc, options.datasetId, options.locale)
  if (!dataset) throw new Error(sketchDataMessage('datasetNotFound', options.locale))
  const targets = orderedTargetIds(editor.state.doc, pageId, requestedIds)
  if (!targets.length) throw new Error(sketchDataMessage('selectEditableTargets', options.locale))

  const order: SketchDataOrder = options.order ?? 'sequential'
  const seed = options.seed ?? Date.now()
  const poolSize = dataset.records?.length || dataset.items.length
  const indices = selectIndices(poolSize, targets.length, order, seed, 0)
  let populated = 0

  changeDataset(editor, `Sketch Data 填充：${dataset.name}`, draft => {
    for (let i = 0; i < targets.length; i++) {
      const id = targets[i]
      const target = draft.nodes[id]
      if (!target) continue
      const pick = indices[i] ?? 0
      if (applyDatasetItemToNode(draft, target, dataset, pick, parents, options.field)) {
        target.sketchData = {
          datasetId: dataset.id,
          order,
          ...(options.field ? { field: options.field } : {}),
          cursor: order === 'sequential' ? nextSequentialCursor(0, targets.length, poolSize) : pick + 1,
        }
        populated++
      }
    }
    if (!populated) {
      throw new Error(sketchDataMessage('incompatibleSelection', options.locale))
    }
    // Materialize a global data source only after at least one target
    // accepted the edit. Its bindings and snapshot must undo together.
    if (!dataset.id.startsWith('builtin-')) {
      const system = draft.designSystem ??= emptySystem()
      const catalog = system.sketchDatasets ??= {}
      if (!Object.hasOwn(catalog, dataset.id)) catalog[dataset.id] = cloneValue(dataset)
    }
    // Never downgrade a newer document. The data binding itself needs 38.
    if (draft.schemaVersion < 38) draft.schemaVersion = 38 as typeof draft.schemaVersion
  })

  return { populated, dataset }
}

function sketchDataInsertionCenter(editor: Editor): Point {
  const view = editor.flushPendingView()
  const size = editor.viewportSize()
  const zoom = Number.isFinite(view.zoom) && view.zoom > 0 ? view.zoom : 1
  const x = (size.width / 2 - view.x) / zoom
  const y = (size.height / 2 - view.y) / zoom
  return {
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
  }
}

/** Insert a new data layer (or linked-data group for structured JSON) on the
 * current page, bound so Refresh Data updates it later. */
export function insertSketchData(
  editor: Editor,
  options: {
    datasetId: string
    order?: SketchDataOrder
    field?: string
    point?: Point
    locale?: 'zh-CN' | 'en'
  },
): { inserted: number; ids: string[]; dataset: SketchDataset } {
  if (editor.readOnly) throw new Error(sketchDataMessage('readOnlyDocument', options.locale))
  if (isProtectedPage(editor.state.doc, editor.state.page)) {
    throw new Error(sketchDataMessage('protectedPage', options.locale))
  }
  const dataset = getSketchDataset(editor.state.doc, options.datasetId, options.locale)
  if (!dataset) throw new Error(sketchDataMessage('datasetNotFound', options.locale))
  const poolSize = dataset.records?.length || dataset.items.length
  if (!poolSize) throw new Error(sketchDataMessage('emptyDataset', options.locale))
  const order: SketchDataOrder = options.order ?? 'sequential'
  const pick = selectIndices(poolSize, 1, order, Date.now(), 0)[0] ?? 0
  const record = dataset.records?.[pick % (dataset.records.length || 1)]
  const rawItem = dataset.items[pick % dataset.items.length] ?? ''
  const center = options.point ?? sketchDataInsertionCenter(editor)
  const selectedField = options.field?.trim() || undefined
  const binding: SketchNodeDataBinding = {
    datasetId: dataset.id,
    order,
    ...(selectedField ? { field: selectedField } : {}),
    cursor: order === 'sequential' ? 1 % poolSize : pick + 1,
  }
  const nodesToInsert: DesignNode[] = []
  let root: DesignNode
  if (record && selectedField) {
    const value = Object.hasOwn(record, selectedField) ? record[selectedField] : undefined
    if (value === undefined) throw new Error(sketchDataMessage('noJsonFields', options.locale))
    if (isImageDataUri(value)) {
      const size = 160
      const image = node('rectangle', center.x - size / 2, center.y - size / 2, size, size)
      image.name = selectedField
      image.fills = [{ ...paint('#ffffff', 'image'), image: value, fit: 'cover', visible: true }]
      image.sketchData = binding
      root = image
      nodesToInsert.push(image)
    } else {
      const text = node('text', center.x - 120, center.y - 18, 240, 36)
      text.name = selectedField
      text.text = value
      text.fontSize = 16
      text.sketchData = binding
      root = text
      nodesToInsert.push(text)
    }
  } else if (record) {
    const fields = (dataset.fields?.length ? dataset.fields : Object.keys(record))
    const padding = 16, gap = 8, maxWidth = 240
    const children: DesignNode[] = []
    let y = padding
    for (const field of fields) {
      const value = record[field]
      if (value === undefined) continue
      if (isImageDataUri(value)) {
        const height = 120
        const image = node('rectangle', padding, y, maxWidth, height)
        image.name = field
        image.fills = [{ ...paint('#ffffff', 'image'), image: value, fit: 'cover', visible: true }]
        children.push(image)
        y += height + gap
      } else {
        const height = 24
        const text = node('text', padding, y, maxWidth, height)
        text.name = field
        text.text = value
        text.fontSize = 14
        children.push(text)
        y += height + gap
      }
    }
    if (!children.length) throw new Error(sketchDataMessage('noJsonFields', options.locale))
    const groupHeight = y - gap + padding
    const groupWidth = maxWidth + padding * 2
    const group = node('group', center.x - groupWidth / 2, center.y - groupHeight / 2, groupWidth, groupHeight)
    group.name = dataset.name
    group.children = children.map(child => child.id)
    group.sketchData = binding
    root = group
    nodesToInsert.push(group, ...children)
  } else if (dataset.kind === 'text' || (!isImageDataUri(rawItem) && dataset.kind !== 'images')) {
    const value = selectedField && record && Object.hasOwn(record, selectedField) ? record[selectedField] : rawItem
    if (value === undefined) throw new Error(sketchDataMessage('noTextItems', options.locale))
    const text = node('text', center.x - 120, center.y - 18, 240, 36)
    text.name = dataset.name
    text.text = value
    text.fontSize = 16
    text.sketchData = binding
    root = text
    nodesToInsert.push(text)
  } else {
    if (!isImageDataUri(rawItem)) throw new Error(sketchDataMessage('noImageItems', options.locale))
    const size = 160
    const image = node('rectangle', center.x - size / 2, center.y - size / 2, size, size)
    image.name = dataset.name
    image.fills = [{ ...paint('#ffffff', 'image'), image: rawItem, fit: 'cover', visible: true }]
    image.sketchData = binding
    root = image
    nodesToInsert.push(image)
  }
  const rootId = root.id
  const result = editor.change(`插入 Sketch Data：${dataset.name}`, draft => {
    const page = draft.pages.find(p => p.id === editor.state.page)
    if (!page) throw new Error(sketchDataMessage('pageUnavailable', options.locale))
    for (const item of nodesToInsert) draft.nodes[item.id] = item
    page.children.push(rootId)
    if (!dataset.id.startsWith('builtin-')) {
      const system = draft.designSystem ??= emptySystem()
      const catalog = system.sketchDatasets ??= {}
      if (!Object.hasOwn(catalog, dataset.id)) catalog[dataset.id] = cloneValue(dataset)
    }
    if (draft.schemaVersion < 38) draft.schemaVersion = 38 as typeof draft.schemaVersion
  }, [rootId])
  if (result.status === 'rejected') throw new Error(result.message)
  return { inserted: 1, ids: [rootId], dataset }
}

/** Menu/toolbar action: populate existing selection, or insert a new layer or
 * linked-data group when the selection is empty (or insertOnly is requested). */
export function applySketchDataMenu(
  editor: Editor,
  datasetId: string,
  options: { insertOnly?: boolean; order?: SketchDataOrder; field?: string; locale?: 'zh-CN' | 'en'; point?: Point } = {},
): { mode: 'inserted'; inserted: number; ids: string[]; dataset: SketchDataset } | { mode: 'populated'; populated: number; dataset: SketchDataset } {
  if (options.insertOnly || editor.state.selection.length === 0) {
    const result = insertSketchData(editor, { datasetId, order: options.order, field: options.field, locale: options.locale, point: options.point })
    return { mode: 'inserted', ...result }
  }
  const result = populateSketchData(editor, { datasetId, order: options.order, field: options.field, locale: options.locale })
  return { mode: 'populated', ...result }
}

/** Populate one materialized component override row from a data source. */
export function populateSketchDataOverride(
  editor: Editor,
  childId: string,
  options: { datasetId: string; order?: SketchDataOrder; field?: string; locale?: 'zh-CN' | 'en' },
): { populated: number; dataset: SketchDataset } {
  if (editor.readOnly) throw new Error(sketchDataMessage('readOnlyDocument', options.locale))
  const doc = editor.state.doc
  const parents = allParents(doc)
  if (isProtectedPage(doc, editor.state.page) || isNodeOnProtectedPage(doc, childId, parents)) {
    throw new Error(sketchDataMessage('protectedPage', options.locale))
  }
  const dataset = getSketchDataset(doc, options.datasetId, options.locale)
  if (!dataset) throw new Error(sketchDataMessage('datasetNotFound', options.locale))
  const child = doc.nodes[childId]
  if (!child || !child.instanceOrigin) throw new Error(sketchDataMessage('invalidOverrideTarget', options.locale))
  if (isEffectivelyLocked(doc, childId, parents)) {
    throw new Error(sketchDataMessage('lockedOverrideTarget', options.locale))
  }
  const disabled = disabledOverrideFields(doc, childId, parents)
  if (child.kind === 'text' && disabled?.has('stringValue')) {
    throw new Error(sketchDataMessage('disabledTextOverride', options.locale))
  }
  if (child.kind !== 'text' && (disabled?.has('image') || disabled?.has('fills'))) {
    throw new Error(sketchDataMessage('disabledImageOverride', options.locale))
  }
  const poolSize = dataset.records?.length || dataset.items.length
  if (!poolSize) throw new Error(sketchDataMessage('emptyDataset', options.locale))
  const order: SketchDataOrder = options.order ?? 'sequential'
  const pick = selectIndices(poolSize, 1, order, Date.now(), 0)[0] ?? 0
  const record = dataset.records?.[pick % (dataset.records.length || 1)]
  const rawItem = dataset.items[pick % dataset.items.length] ?? ''
  if (record && options.field && !Object.hasOwn(record,options.field))
    throw new Error(sketchDataMessage('noJsonFields', options.locale))
  if (child.kind === 'text') {
    const value = options.field && record && record[options.field] !== undefined
      ? record[options.field]
      : record ? matchRecordFieldForLayer(record, child.name) ?? rawItem : rawItem
    if (value === undefined || isImageDataUri(value) || typeof value !== 'string') {
      throw new Error(sketchDataMessage('noTextItems', options.locale))
    }
    const result = editor.setSketchTextOverride(childId, value, value === '' ? { explicitBlank: true } : undefined)
    if (result?.status === 'rejected') {
      throw new Error(result.message || sketchDataMessage('overrideNotApplied', options.locale))
    }
    return { populated: 1, dataset }
  }
  const image = options.field && record && isImageDataUri(record[options.field])
    ? record[options.field]
    : record ? matchRecordFieldForLayer(record, child.name) : rawItem
  if (!isImageDataUri(image)) throw new Error(sketchDataMessage('noImageItems', options.locale))
  const result = editor.updateProperties([childId], (node, draft) => {
    applyImageFillToNode(draft, node, image)
  }, '覆盖实例图片数据')
  if (result?.status === 'rejected') {
    throw new Error(result.message || sketchDataMessage('overrideNotApplied', options.locale))
  }
  return { populated: 1, dataset }
}

export function countBoundSketchDataNodes(doc: DesignDocument, ids?: string[]): number {
  const parents = allParents(doc)
  if (ids) {
    return ids.filter(id => !!doc.nodes[id]?.sketchData && !isNodeOnProtectedPage(doc, id, parents)).length
  }
  return Object.values(doc.nodes).filter(n => !!n.sketchData && !isNodeOnProtectedPage(doc, n.id, parents)).length
}

/** An explicit target list (including []) always wins. Only an empty
 * editor selection with no explicit list requests the entire current page. */
export function sketchDataTargets(editor: Editor, targetIds?: string[]): string[] {
  if (editor.readOnly) return []
  const { doc, page, selection } = editor.state
  if (isProtectedPage(doc, page)) return []
  const parents = editor.parentMap(doc)
  const explicit = targetIds ?? (selection.length ? selection : undefined)
  if (explicit) {
    if (selectionHasProtectedTarget(doc, page, explicit, parents) || selectionHasLockedTarget(doc, explicit, parents)) {
      return []
    }
    const bound = explicit.filter(id => doc.nodes[id]?.sketchData)
    return bound.length ? orderedTargetIds(doc, page, bound) : []
  }
  const bound = Object.keys(doc.nodes).filter(id => !!doc.nodes[id]?.sketchData && !isNodeOnProtectedPage(doc, id, parents))
  return bound.length ? orderedTargetIds(doc, page, bound) : []
}

export function detachSketchData(editor: Editor, locale?: 'zh-CN' | 'en'): number {
  if (editor.readOnly) throw new Error(sketchDataMessage('readOnlyDocument', locale))
  const { doc, page, selection } = editor.state
  const parents = editor.parentMap(doc)
  if (selectionHasProtectedTarget(doc, page, selection, parents)) {
    throw new Error(sketchDataMessage('protectedPage', locale))
  }
  if (selectionHasLockedTarget(doc, selection, parents)) {
    throw new Error(sketchDataMessage('lockedSelection', locale))
  }
  const targets = sketchDataTargets(editor, selection)
  if (!targets.length) throw new Error(sketchDataMessage('selectBoundTargets', locale))
  changeDataset(editor, '断开 Sketch Data 绑定', draft => {
    for (const id of targets) delete draft.nodes[id].sketchData
  })
  return targets.length
}

export function refreshSketchData(
  editor: Editor,
  targetIds?: string[],
  seed = Date.now(),
  locale?: 'zh-CN' | 'en',
): { refreshed: number } {
  if (editor.readOnly) throw new Error(sketchDataMessage('readOnlyDocument', locale))
  const { doc, page, selection } = editor.state
  const parents = editor.parentMap(doc)
  const explicit = targetIds ?? (selection.length ? selection : undefined)
  if (isProtectedPage(doc, page) || (explicit && selectionHasProtectedTarget(doc, page, explicit, parents))) {
    throw new Error(sketchDataMessage('protectedPage', locale))
  }
  if (explicit && selectionHasLockedTarget(doc, explicit, parents)) {
    throw new Error(sketchDataMessage('lockedSelection', locale))
  }
  const ordered = sketchDataTargets(editor, targetIds)
  if (!ordered.length) throw new Error(sketchDataMessage('noBoundTargets', locale))

  let refreshed = 0
  changeDataset(editor, '刷新 Sketch Data 填充数据', draft => {
    // Group by datasetId + order + field so random decks stay deduplicated across sibling cards!
    const groups = new Map<string, string[]>()
    for (const id of ordered) {
      const b = draft.nodes[id].sketchData
      if (!b) continue
      const key = JSON.stringify([b.datasetId, b.order, b.field])
      const list = groups.get(key) ?? []
      list.push(id)
      groups.set(key, list)
    }
    let groupIdx = 0
    for (const [, ids] of groups) {
      const firstBinding = draft.nodes[ids[0]].sketchData!
      const dataset = getSketchDataset(draft, firstBinding.datasetId, locale)
      if (!dataset) throw new Error(sketchDataMessage('missingBoundDataset', locale))
      const poolSize = dataset.records?.length || dataset.items.length
      const startCursor = firstBinding.cursor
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
        if (applyDatasetItemToNode(draft, target, dataset, pick, parents, firstBinding.field)) refreshed++
      }
      // Advance past the whole batch, not one item. The next refresh of three
      // cards must begin at record 3, not record 1.
      if (ids.length && poolSize > 0) {
        const next = firstBinding.order === 'sequential'
          ? nextSequentialCursor(indices[0] ?? 0, ids.length, poolSize)
          : ((indices[0] ?? 0) + ids.length) % poolSize
        for (const id of ids) {
          const binding = draft.nodes[id]?.sketchData
          if (binding) binding.cursor = next
        }
      }
    }
  })
  return { refreshed }
}

type SketchSupplierKind = 'text' | 'image'

/** A one-shot local supplier request owned by the current editor turn. */
export function prepareSketchDataSupplier(editor: Editor, kind: SketchSupplierKind, resolveImage?: (resource: string) => string) {
  if (editor.readOnly) throw new Error(sketchDataMessage('readOnlyDocument'))
  const { doc, page, selection, version } = editor.state
  const parents = editor.parentMap(doc)
  if (selectionHasProtectedTarget(doc, page, selection, parents)) throw new Error(sketchDataMessage('protectedPage'))
  if (selectionHasLockedTarget(doc, selection, parents)) throw new Error(sketchDataMessage('lockedSelection'))
  const generation = editor.sessionGeneration
  const supported = (node: DesignNode) => kind === 'text' ? node.kind === 'text'
    : ['rectangle', 'ellipse', 'polygon', 'star', 'vector'].includes(node.kind)
  const ids = orderedTargetIds(doc, page, selection).filter(id => supported(doc.nodes[id]))
  if (!ids.length) throw new Error(kind === 'text'
    ? 'Choose at least one editable text layer for this data supplier'
    : 'Choose at least one editable shape for this image supplier')
  if (ids.length > 128) throw new Error('This data supplier can fill at most 128 layers per request')
  let used = false
  return {
    count: ids.length,
    apply(values: unknown) {
      if (used) throw new Error('The supplier request has ended')
      used = true
      if (!Array.isArray(values) || values.length !== ids.length ||
        Array.from(values).some(value => typeof value !== 'string' || value.length > 4096)) {
        throw new Error('The supplier must return one string (up to 4096 characters) per layer')
      }
      const current = () => {
        const state = editor.state
        return state.doc.id === doc.id && state.page === page && state.version === version &&
          editor.sessionGeneration === generation && state.selection.length === selection.length &&
          state.selection.every((id, i) => id === selection[i])
      }
      if (!current()) throw new Error('The document or selection changed during the supplier request')
      let materialized = values
      if (kind === 'image') {
        if (!resolveImage) throw new Error('Image resource resolver is unavailable')
        materialized = values.map(value => {
          const image = resolveImage(value)
          if (!isImageDataUri(image)) throw new Error(sketchDataMessage('noImageItems'))
          return image
        })
      }
      if (!current()) throw new Error('The document or selection changed during the supplier request')
      changeDataset(editor, kind === 'image' ? 'Sketch Data: supply images' : 'Sketch Data: supply text', draft => {
        for (let i = 0; i < ids.length; i++) {
          const target = draft.nodes[ids[i]]
          if (!target || !supported(target)) throw new Error('The supplier target changed')
          if (kind === 'image') applyImageFillToNode(draft, target, materialized[i])
          else applyTextDataToNode(target, materialized[i])
        }
      })
    },
  }
}

export function prepareSketchTextSupplier(editor: Editor) { return prepareSketchDataSupplier(editor, 'text') }
