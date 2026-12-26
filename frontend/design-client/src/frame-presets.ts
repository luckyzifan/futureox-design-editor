import { useSyncExternalStore } from 'react'
import { rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import { interfacePreference, type UiMode } from './interface-preference'
import { sketchTemplateSection, tileSketchSection } from './sketch-sections'
import { rememberFigmaFrameSize } from './figma-frame-size'
import type { Editor } from './engine'
import { defaultSizing, node, type DesignDocument, type DesignNode, type Matrix } from './model'
import { allParents, apply, bounds, boxPoints, multiply } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { unbindNodeProperties } from './node-bindings'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { createShapeSeed } from './shape-creation'
import { canvasActions, CanvasAction, ActionSource, ActionOutcome, ActionReason } from './canvas-action-diagnostics'
import { sketchFrameAdjustsContent, sketchFrameContentPatches } from './sketch-frame-resize'

export const sketchFrameCategories = { phone: '手机', tablet: '平板', desktop: '桌面', presentation: '演示文稿', watch: '手表', paper: '纸张', social: '社交媒体' } as const
export const frameCategories = {
  phone: '手机', tablet: '平板', desktop: '桌面', presentation: '演示文稿', watch: '手表',
  paper: '纸张', social: '社交媒体', plugin: 'Figma 社区', archive: '归档',
} as const
export type FrameCategory = keyof typeof frameCategories
export type FramePreset = { id: string; category: FrameCategory | 'custom'; name: string; width: number; height: number }
type PresetGroups = [FrameCategory, [name: string, width: number, height: number][]][]
const sketchSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
// Sketch generated IDs from the original row index. Keep those IDs for the
// existing rows so saved viewport/template references survive reordering the
// phone list, and give newer rows stable name-based IDs instead.
const legacySketchPhoneIds: Readonly<Record<string, string>> = Object.freeze({
  'iPhone 13 mini': 'phone-0',
  'iPhone 13 Pro Max': 'phone-2',
  'iPhone 13 / 13 Pro': 'phone-3',
  'iPhone 11 Pro Max': 'phone-4',
  'iPhone 11 Pro / X': 'phone-5',
  'iPhone 8 Plus': 'phone-6',
  'iPhone 8': 'phone-7',
  'Android Small': 'phone-8',
  'Android Large': 'phone-9',
  'iPhone 17': 'phone-12',
  'iPhone 17 Air': 'phone-13',
  'iPhone 17 Pro': 'phone-14',
  'iPhone 17 Pro Max': 'phone-15',
})
// Legacy preset IDs retained for Figma archive & non-phone catalogues even after
// Sketch modernized its device presets (#5153).
const legacyFigmaPresetIds: Readonly<Record<string, string>> = Object.freeze({
  ...legacySketchPhoneIds,
  'iPhone SE': 'phone-1',
  'Google Pixel 2': 'phone-10',
  'Google Pixel 2 XL': 'phone-11',
  'iPad mini 5': 'tablet-0',
  'Surface Pro 4': 'tablet-1',
  MacBook: 'desktop-0',
  'MacBook Pro': 'desktop-1',
  'Surface Book': 'desktop-2',
  iMac: 'desktop-3',
  'Macintosh 128k': 'desktop-4',
  'Slide 16:9': 'presentation-0',
  'Slide 4:3': 'presentation-1',
  'Apple Watch 42mm': 'watch-0',
  'Apple Watch 38mm': 'watch-1',
  A4: 'paper-0',
  A5: 'paper-1',
  A6: 'paper-2',
  Letter: 'paper-3',
  Tabloid: 'paper-4',
  'Twitter header': 'social-0',
  'Facebook post': 'social-1',
  'Facebook cover': 'social-2',
  'Instagram post': 'social-3',
  'Instagram story': 'social-4',
  'Dribbble shot': 'social-5',
  'Dribbble shot HD': 'social-6',
  'LinkedIn cover': 'social-7',
  'Plugin icon': 'plugin-0',
  'Profile banner': 'plugin-1',
  'Plugin / file cover': 'plugin-2',
})
const sketchGroups: PresetGroups = [
  ['phone', [
    ['iPhone 17',402,874],['iPhone 17 Air',420,912],['iPhone 17 Pro',402,874],['iPhone 17 Pro Max',440,956],
    ['iPhone 16',393,852],['iPhone 16 Plus',430,932],['iPhone 16 Pro',402,874],['iPhone 16 Pro Max',440,956],
    ['iPhone 15',393,852],['iPhone 15 Plus',430,932],['iPhone 15 Pro',393,852],['iPhone 15 Pro Max',430,932],
    ['iPhone 14',390,844],['iPhone 14 Plus',428,926],['iPhone 14 Pro',393,852],['iPhone 14 Pro Max',430,932],
    ['iPhone SE',375,667],
    ['Pixel 9',412,915],['Pixel 9 Pro',427,952],['Galaxy S25',412,915],['Android Compact',412,917],
    ['iPhone 13 mini',375,812],['iPhone 13 Pro Max',428,926],['iPhone 13 / 13 Pro',390,844],
    ['iPhone 11 Pro Max',414,896],['iPhone 11 Pro / X',375,812],['iPhone 8 Plus',414,736],['iPhone 8',375,667],
    ['Android Small',360,640],['Android Large',360,800],
  ]],
  ['tablet', [
    ['iPad mini 8.3"',744,1133],['iPad Air 11"',820,1180],['iPad Pro 11"',834,1194],
    ['iPad Pro 13"',1032,1376],['Surface Pro 8',1440,960],
  ]],
  ['desktop', [
    ['MacBook Air 13"',1280,832],['MacBook Air 15"',1440,932],['MacBook Pro 14"',1512,982],
    ['MacBook Pro 16"',1728,1117],['Desktop 1440',1440,1024],['Desktop 1920',1920,1080],
  ]],
  ['presentation', [['Slide 16:9',1920,1080],['Slide 4:3',1024,768]]],
  ['watch', [
    ['Apple Watch Series 10 42mm',187,223],['Apple Watch Series 10 46mm',208,248],
    ['Apple Watch Ultra 49mm',205,251],['Apple Watch 41mm',176,215],['Apple Watch 45mm',198,242],
  ]],
  ['paper', [['A4',595,842],['A5',420,595],['A6',297,420],['Letter',612,792],['Tabloid',792,1224]]],
  ['social', [['Twitter header',1500,500],['Facebook post',1200,630],['Facebook cover',820,312],['Instagram post',1080,1350],['Instagram story',1080,1920],['Dribbble shot',400,300],['Dribbble shot HD',800,600],['LinkedIn cover',1584,396]]],
]
const sketchModernizedCategories = new Set<FrameCategory>(['tablet', 'desktop', 'watch'])
export const sketchFramePresets: readonly FramePreset[] = sketchGroups.flatMap(([category, entries]) =>
  entries.map(([name, width, height], index) => ({
    id: category === 'phone'
      ? legacySketchPhoneIds[name] ?? `sketch-phone-${sketchSlug(name)}`
      : sketchModernizedCategories.has(category)
        ? `sketch-${category}-${sketchSlug(name)}`
        : `${category}-${index}`,
    category, name, width, height,
  })))

// Logical canvas sizes from Figma Desktop 126.13.5, in its panel order.
const figmaGroups: PresetGroups = [
  ['phone', [
    ['iPhone Duo, Closed', 466, 678],
    ['iPhone Duo, Open', 951, 669],
    ['iPhone 18 Pro', 402, 874],
    ['iPhone 18 Pro Max', 440, 956],
    ['iPhone 17', 402, 874],
    ['iPhone 16 & 17 Pro', 402, 874],
    ['iPhone 16', 393, 852],
    ['iPhone 16 & 17 Pro Max', 440, 956],
    ['iPhone 16 Plus', 430, 932],
    ['iPhone Air', 420, 912],
    ['iPhone 14 & 15 Pro Max', 430, 932],
    ['iPhone 14 & 15 Pro', 393, 852],
    ['iPhone 13 & 14', 390, 844],
    ['iPhone 14 Plus', 428, 926],
    ['Android Compact', 412, 917],
    ['Android Medium', 700, 840],
  ]],
  ['tablet', [
    ['iPad mini 8.3', 744, 1133],
    ['Surface Pro 8', 1440, 960],
    ['iPad Pro 11"', 834, 1194],
    ['iPad Pro 12.9"', 1024, 1366],
    ['Android Expanded', 1280, 800],
  ]],
  ['desktop', [
    ['MacBook Air', 1280, 832],
    ['MacBook Pro 14"', 1512, 982],
    ['MacBook Pro 16"', 1728, 1117],
    ['Desktop', 1440, 1024],
    ['Wireframes', 1440, 1024],
    ['TV', 1280, 720],
  ]],
  ['presentation', [
    ['Slide 16:9', 1920, 1080],
    ['Slide 4:3', 1024, 768],
  ]],
  ['watch', [
    ['Apple Watch Series 10 42mm', 187, 223],
    ['Apple Watch Series 10 46mm', 208, 248],
    ['Apple Watch 41mm', 176, 215],
    ['Apple Watch 45mm', 198, 242],
    ['Apple Watch 44mm', 184, 224],
    ['Apple Watch 40mm', 162, 197],
  ]],
  ['paper', [
    ['A4', 595, 842],
    ['A5', 420, 595],
    ['A6', 297, 420],
    ['Letter', 612, 792],
    ['Tabloid', 792, 1224],
  ]],
  ['social', [
    ['X (Twitter) post', 1200, 675],
    ['X (Twitter) header', 1500, 500],
    ['Facebook post', 1200, 630],
    ['Facebook cover', 820, 312],
    ['Instagram post', 1080, 1350],
    ['Instagram story', 1080, 1920],
    ['Dribbble shot', 400, 300],
    ['Dribbble shot HD', 800, 600],
    ['LinkedIn cover', 1584, 396],
  ]],
  ['plugin', [
    ['Plugin icon', 128, 128],
    ['Profile banner', 1680, 240],
    ['Plugin / file cover', 1920, 1080],
  ]],
  ['archive', [
    ['iPhone 13 mini', 375, 812],
    ['iPhone SE', 320, 568],
    ['iPhone 13 Pro Max', 428, 926],
    ['iPhone 13 / 13 Pro', 390, 844],
    ['iPhone 11 Pro Max', 414, 896],
    ['iPhone 11 Pro / X', 375, 812],
    ['iPhone 8 Plus', 414, 736],
    ['iPhone 8', 375, 667],
    ['Android Small', 360, 640],
    ['Android Large', 360, 800],
    ['Google Pixel 2', 411, 731],
    ['Google Pixel 2 XL', 411, 823],
    ['iPad mini 5', 768, 1024],
    ['Surface Pro 4', 1368, 912],
    ['MacBook', 1152, 700],
    ['MacBook Pro', 1440, 900],
    ['Surface Book', 1500, 1000],
    ['Apple Watch 42mm', 156, 195],
    ['Apple Watch 38mm', 136, 170],
    ['iMac', 1280, 720],
    ['Macintosh 128k', 512, 342],
  ]],
]
const previousPresetNames: Readonly<Record<string, string>> = {
  'iPhone 16 & 17 Pro': 'iPhone 17 Pro',
  'iPhone 16 & 17 Pro Max': 'iPhone 17 Pro Max',
  'iPhone Air': 'iPhone 17 Air',
  'X (Twitter) header': 'Twitter header',
}
const existingPresetIds = new Map(Object.entries(legacyFigmaPresetIds))
export const framePresets: readonly FramePreset[] = figmaGroups.flatMap(([category, entries]) =>
  entries.map(([name, width, height]) => {
    const previousName = previousPresetNames[name] ?? name
    const id = existingPresetIds.get(previousName) ?? `figma-${category}-${sketchSlug(name)}`
    return { id, category, name, width, height }
  }))

export const CUSTOM_FRAME_PRESETS_KEY = 'forma.custom-frame-presets.v1'
export type CustomFramePreset = { id: string; name: string; width: number; height: number }
const MAX_CUSTOM_FRAME_PRESETS = 64
let customFrameSnapshot: readonly CustomFramePreset[] = []
let customFrameLoaded = false
let customFrameRaw: string | null | undefined
const customFrameListeners = new Set<() => void>()
function customFrameStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage } catch { return undefined }
}
function validCustomFramePreset(value: unknown): value is CustomFramePreset {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  return typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 80 &&
    typeof item.name === 'string' && item.name.trim().length > 0 && item.name.length <= 80 &&
    typeof item.width === 'number' && typeof item.height === 'number' && validFrameSize(item.width, item.height)
}
function loadCustomFramePresets(): readonly CustomFramePreset[] {
  const target = customFrameStorage()
  if (!target) {
    if (!customFrameLoaded) {
      customFrameLoaded = true
      customFrameRaw = null
      customFrameSnapshot = Object.freeze([])
    }
    return customFrameSnapshot
  }
  let raw: string | null = null
  try { raw = target.getItem(CUSTOM_FRAME_PRESETS_KEY) ?? null } catch { raw = null }
  if (customFrameLoaded && raw === customFrameRaw) return customFrameSnapshot
  customFrameLoaded = true; customFrameRaw = raw
  if (!raw) { customFrameSnapshot = Object.freeze([]); return customFrameSnapshot }
  try {
    const parsed: unknown = JSON.parse(raw)
    const list = Array.isArray(parsed) ? parsed : []
    const seen = new Set<string>()
    const out: CustomFramePreset[] = []
    for (const item of list) {
      if (out.length >= MAX_CUSTOM_FRAME_PRESETS) break
      if (!validCustomFramePreset(item) || seen.has(item.id)) continue
      seen.add(item.id)
      out.push({ id: item.id, name: item.name.trim(), width: item.width, height: item.height })
    }
    customFrameSnapshot = Object.freeze(out)
  } catch { customFrameSnapshot = Object.freeze([]) }
  return customFrameSnapshot
}
function persistCustomFramePresets(next: readonly CustomFramePreset[]): boolean {
  customFrameLoaded = true
  customFrameSnapshot = Object.freeze(next.slice(0, MAX_CUSTOM_FRAME_PRESETS))
  const serialized = JSON.stringify(customFrameSnapshot)
  const target = customFrameStorage()
  let saved = true
  try { target?.setItem(CUSTOM_FRAME_PRESETS_KEY, serialized) } catch { saved = false }
  customFrameRaw = target && saved ? serialized : null
  customFrameListeners.forEach(listener => listener())
  return saved
}
function onCustomFrameStorage(event: StorageEvent) {
  if (event.key === CUSTOM_FRAME_PRESETS_KEY || event.key === null) {
    customFrameLoaded = false; customFrameRaw = undefined
    loadCustomFramePresets(); customFrameListeners.forEach(listener => listener())
  }
}
export function customFramePresets(): readonly CustomFramePreset[] { return loadCustomFramePresets() }
export function useCustomFramePresets(): readonly CustomFramePreset[] {
  return useSyncExternalStore(listener => {
    customFrameListeners.add(listener)
    if (customFrameListeners.size === 1 && typeof window !== 'undefined') window.addEventListener('storage', onCustomFrameStorage)
    return () => {
      customFrameListeners.delete(listener)
      if (!customFrameListeners.size && typeof window !== 'undefined') window.removeEventListener('storage', onCustomFrameStorage)
    }
  }, customFramePresets, () => [])
}
export function createCustomFramePreset(name: string, width: number, height: number): CustomFramePreset {
  const en = interfacePreference.getSnapshot().locale === 'en'
  const clean = name.trim()
  if (!clean || clean.length > 80 || /[\u0000-\u001f\u007f]/.test(clean)) {
    throw new Error(en ? 'Preset name must be 1–80 printable characters' : '预设名称须为 1–80 个可见字符')
  }
  if (!validFrameSize(width, height)) {
    throw new Error(en ? 'Width and height must be integers from 1 to 100000' : '宽高必须为 1–100000 的整数')
  }
  const current = loadCustomFramePresets()
  if (current.length >= MAX_CUSTOM_FRAME_PRESETS) {
    throw new Error(en ? 'Custom frame preset limit reached' : '自定义画框预设数量已达上限')
  }
  const normalizedName = clean.toLocaleLowerCase()
  if (current.some(item => item.name.trim().toLocaleLowerCase() === normalizedName)) {
    throw new Error(en ? 'A custom frame preset with this name already exists' : '已存在同名的自定义画框预设')
  }
  const preset = { id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`, name: clean, width, height }
  persistCustomFramePresets([...current, preset])
  return preset
}
export function deleteCustomFramePreset(id: string): boolean {
  const current = loadCustomFramePresets()
  const next = current.filter(item => item.id !== id)
  if (next.length === current.length) return false
  persistCustomFramePresets(next)
  return true
}
export function resetCustomFramePresets(): boolean {
  const current = loadCustomFramePresets()
  if (current.length) persistCustomFramePresets([])
  let removed = true
  try { customFrameStorage()?.removeItem(CUSTOM_FRAME_PRESETS_KEY) } catch { removed = false }
  customFrameRaw = null
  customFrameListeners.forEach(listener => listener())
  return removed
}
export function filterFramePresets(query: string, category: FrameCategory | 'custom' | 'all', mode: UiMode = 'figma') {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const base = mode === 'figma' ? framePresets : sketchFramePresets
  const custom = customFramePresets().map(preset => ({ ...preset, category: 'custom' as const }))
  const presets: readonly FramePreset[] = category === 'custom' ? custom : category === 'all' ? [...base, ...custom] : base
  return presets.filter(preset => {
    if (category !== 'all' && preset.category !== category) return false
    const priorName = previousPresetNames[preset.name] ?? ''
    const search = `${preset.name} ${priorName} ${preset.width} ${preset.height}`.toLocaleLowerCase()
    return terms.every(term => search.includes(term))
  })
}
export function validFrameSize(width: number, height: number) {
  return [width, height].every(value => Number.isInteger(value) && value >= 1 && value <= 100000)
}
/** Iterative, bounded-by-node-count traversal: imported depth cannot exhaust the
 * JS call stack. Reject repeated/missing links instead of guessing placement for
 * cyclic or multiply-parented graphs. Hidden and locked nodes remain included. */
export function framePlacementRight(doc: DesignDocument, pageId: string): number {
  const owner = doc.pages.find(page => page.id === pageId)
  if (!owner) throw new Error('Invalid frame placement page')
  const stack: { id: string; matrix: Matrix }[] = owner.children.map(id => ({ id, matrix: [1,0,0,1,0,0] }))
  const visited = new Set<string>()
  let right = -Infinity
  while (stack.length) {
    const {id,matrix} = stack.pop()!
    if (visited.has(id) || !doc.nodes[id]) throw new Error('Invalid frame placement hierarchy')
    visited.add(id)
    const n = doc.nodes[id], world = multiply(matrix,n.transform)
    const b = bounds(boxPoints({x:0,y:0,width:n.width,height:n.height}).map(point => apply(world,point)))
    if (![b.x,b.y,b.width,b.height].every(Number.isFinite)) throw new Error('Invalid frame placement bounds')
    right = Math.max(right,b.x+b.width)
    for (const child of n.children) stack.push({id:child,matrix:world})
  }
  return right
}
export function createPresetFrame(editor: Editor, size: { name: string; width: number; height: number }, kind: 'frame' | 'graphic' = 'frame') {
  const trace = canvasActions(editor), token = trace.begin(CanvasAction.create, ActionSource.menu, { commandCode: 204, targetCount: 1 })
  let outcome: typeof ActionOutcome[keyof typeof ActionOutcome] = ActionOutcome.rejected
  let reason: typeof ActionReason[keyof typeof ActionReason] = ActionReason.validation
  let widthComparison = 0, heightComparison = 0
  try {
    if (!validFrameSize(size.width,size.height)) return { ok: false, error: '宽高必须为 1–100000 的整数' }
    if (editor.readOnly) {
      outcome = ActionOutcome.blocked; reason = ActionReason.validation
      return { ok: false, error: '只读文档不能创建画板' }
    }
    if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) {
      outcome = ActionOutcome.blocked; reason = ActionReason.busy
      return { ok: false, error: '请先结束当前输入或操作' }
    }
    const { doc, page, view } = editor.state, owner = doc.pages.find(p => p.id === page)
    if (!owner || isProtectedPage(doc, page)) return { ok: false, error: '当前页面不可用' }
    let x = (80 - view.x) / view.zoom, y = (80 - view.y) / view.zoom
    const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
    const section = sketch ? sketchTemplateSection(editor) : undefined
    if (section || sketch && !owner.children.length) {
      x = y = 0
    } else if (kind === 'graphic') {
      const frames = owner.children.map(id => doc.nodes[id]).filter(layer => layer?.kind === 'frame' && layer.visible)
      const firstFrame = frames[0]
      const anchor = frames.reverse().find(layer => layer.graphic) ?? firstFrame
      if (anchor) {
        const box = bounds(boxPoints({x:0,y:0,width:anchor.width,height:anchor.height}).map(point => apply(anchor.transform,point)))
        x = Math.round(box.x + box.width + 100)
        y = Math.round(box.y)
      }
    } else {
      let right: number
      try { right = framePlacementRight(doc,page) }
      catch { return {ok:false,error:'页面层级无效，无法安全放置画板'} }
      if (Number.isFinite(right)) {
        if (sketch) {
          // Sketch tiles new frames in one horizontal row aligned to the
          // rightmost root's top edge instead of dropping to the viewport Y.
          let anchorY = y
          let maxRight = -Infinity
          for (const rootId of owner.children) {
            const root = doc.nodes[rootId]
            if (!root) continue
            const box = bounds(boxPoints({x:0,y:0,width:root.width,height:root.height}).map(point => apply(root.transform,point)))
            if (![box.x,box.y,box.width,box.height].every(Number.isFinite)) continue
            if (box.x + box.width >= maxRight) {
              maxRight = box.x + box.width
              anchorY = box.y
            }
          }
          x = right + 64
          y = anchorY
        } else x = Math.max(x, right + 64)
      }
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, error: '当前画布位置不可用' }
    const frame = kind === 'graphic' ? createShapeSeed('graphic') : node('frame',x,y,size.width,size.height)
    if (!sketch && kind === 'frame') frame.blend = 'pass-through'
    if (frame.graphic) {
      Object.assign(frame, {width:size.width, height:size.height, transform:[1,0,0,1,x,y]})
    }
    frame.name = size.name || (interfacePreference.getSnapshot().locale === 'en' ? 'Custom frame' : '自定义画板')
    const result = editor.change(frame.graphic ? '创建图形模板' : '创建设备画板', draft => {
      if (isProtectedPage(draft, page)) throw new Error('当前页面不可用')
      if (frame.graphic && draft.schemaVersion < 23) draft.schemaVersion = 23
      draft.nodes[frame.id] = frame
      if (section) {
        draft.nodes[section].children.push(frame.id)
        tileSketchSection(draft, section, [frame.id])
      } else draft.pages.find(p => p.id === page)!.children.push(frame.id)
    },[frame.id])
    if (result.status !== 'committed') return { ok:false,error:'画板未创建，请结束当前编辑后重试' }
    rememberFigmaFrameSize(editor, frame.id)
    const actual = editor.state.doc.nodes[frame.id]
    widthComparison = actual.width === size.width ? 1 : 2; heightComparison = actual.height === size.height ? 1 : 2
    outcome = ActionOutcome.committed; reason = ActionReason.none
    if (frame.graphic) editor.set({tool:'select'})
    editor.requestReveal([frame.id])
    return { ok:true,id:frame.id }
  } finally {
    trace.finish(token,outcome,reason,{expectedWidthComparison:widthComparison,expectedHeightComparison:heightComparison})
  }
}

export type FrameSizePresetGate = 'ready' | 'locked' | 'protected' | 'instance' | 'graphic' | 'unavailable' | 'stale'
const framePresetRefusalText: Record<Exclude<FrameSizePresetGate, 'ready'>, string> = {
  locked: '画板已锁定',
  protected: '只读文档或受保护页面不能修改画板尺寸',
  instance: '组件实例不能直接套用画板尺寸预设',
  graphic: '图形容器不使用画板尺寸预设',
  unavailable: '请先选中一个画板',
  stale: '所选画板已变化，请关闭后重新打开',
}
function chainLocked(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>) {
  const seen = new Set<string>()
  for (let current: string | undefined = id; current && doc.nodes[current]; current = parents.get(current)) {
    if (!seen.add(current)) return true
    if (doc.nodes[current].locked) return true
  }
  return false
}
function owningPage(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>) {
  const seen = new Set<string>()
  let current = id
  while (doc.nodes[current]) {
    if (!seen.add(current)) return
    const parent = parents.get(current)
    if (!parent) return
    if (!doc.nodes[parent]) return parent
    current = parent
  }
}
/** Ordinary selected frames only. Graphic containers stay on their own template path. */
export function frameSizePresetGate(
  doc: DesignDocument,
  page: string,
  selection: readonly string[],
  parents: ReadonlyMap<string, string>,
  frameId?: string,
  readOnly = false,
): FrameSizePresetGate {
  if (readOnly || isProtectedPage(doc, page)) return 'protected'
  const id = frameId ?? (selection.length === 1 ? selection[0] : '')
  if (!id || selection.length !== 1 || selection[0] !== id) return frameId ? 'stale' : 'unavailable'
  const target = doc.nodes[id]
  if (!target || target.kind !== 'frame') return frameId ? 'stale' : 'unavailable'
  if (protectedNodeReason(doc, id, createProtectedNodeScope(doc, parents)) !== null) return 'protected'
  if (target.graphic) return 'graphic'
  if (target.instance || target.instanceOrigin) return 'instance'
  if (chainLocked(doc, id, parents)) return 'locked'
  if (owningPage(doc, id, parents) !== page) return 'stale'
  return 'ready'
}
function presetExceedsLimits(target: DesignNode, width: number, height: number) {
  if (!target.sizing) return false
  const limits = { ...defaultSizing(), ...target.sizing }
  return width < limits.minWidth || width > limits.maxWidth || height < limits.minHeight || height > limits.maxHeight
}
function parentStretchOwnsSize(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>) {
  const parent = doc.nodes[parents.get(id) || '']
  const target = doc.nodes[id]
  if (!parent?.layout || parent.layout.mode === 'none' || !target) return false
  const sizing = { ...defaultSizing(), ...target.sizing }
  if (sizing.absolute) return false
  return (sizing.alignSelf ?? parent.layout.align) === 'stretch'
}
/** Resize the selected frame to a logical preset. Children stay on the existing
 * layout solve: constraints for free frames, auto layout for flow frames.
 * A result that does not keep the requested size is refused before history. */
export function applyFrameSizePreset(editor: Editor, size: { width: number; height: number }, frameId?: string) {
  if (!validFrameSize(size.width, size.height)) return { ok: false as const, error: '宽高必须为 1–100000 的整数' }
  if (editor.readOnly) return { ok: false as const, error: framePresetRefusalText.protected }
  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor))
    return { ok: false as const, error: '请先结束当前输入或操作' }
  const id = frameId ?? (editor.state.selection.length === 1 ? editor.state.selection[0] : '')
  const gate = frameSizePresetGate(editor.state.doc, editor.state.page, editor.state.selection, editor.parentMap(), frameId, editor.readOnly)
  if (gate !== 'ready') return { ok: false as const, error: framePresetRefusalText[gate] }
  const target = editor.state.doc.nodes[id]
  if (!target) return { ok: false as const, error: framePresetRefusalText.stale }
  if (presetExceedsLimits(target, size.width, size.height))
    return { ok: false as const, error: '预设尺寸超出该画板的最小或最大尺寸' }
  if (parentStretchOwnsSize(editor.state.doc, id, editor.parentMap()))
    return { ok: false as const, error: '父级自动布局会改写该画板尺寸，预设未应用' }
  const source = editor.state.doc
  const pageId = editor.state.page
  const result = editor.change('应用画板尺寸预设', draft => {
    const draftParents = allParents(draft)
    const protectedScope = createProtectedNodeScope(draft, draftParents)
    if (isProtectedPage(draft, pageId) || protectedNodeReason(draft, id, protectedScope) !== null)
      throw new Error(framePresetRefusalText.protected)
    const node = draft.nodes[id]
    if (!node || node.kind !== 'frame' || node.graphic || node.instance || node.instanceOrigin || isEffectivelyLocked(draft, id, draftParents))
      throw new Error(framePresetRefusalText.stale)
    unbindNodeProperties(node, ['width', 'height'])
    node.width = size.width
    node.height = size.height
    if (node.sizing || node.layout && node.layout.mode !== 'none') {
      const sizing = { ...defaultSizing(), ...node.sizing, width: 'fixed' as const, height: 'fixed' as const }
      delete sizing.widthRatio
      delete sizing.heightRatio
      node.sizing = sizing
    }
    if (source.nodes[id]) {
      rebaseNodeLocalGeometryAnimations(draft, source.nodes[id], node)
    }
    if (interfacePreference.getSnapshot().uiMode === 'sketch' && !sketchFrameAdjustsContent(source, node)) {
      const patches = sketchFrameContentPatches(source, id, { width: size.width, height: size.height, sizing: node.sizing })
      if (patches) for (const [patchId, patch] of Object.entries(patches)) {
        if (patchId !== id && draft.nodes[patchId]) Object.assign(draft.nodes[patchId], patch)
      }
    }
  }, undefined, [id], 'user', 'resize', document => {
    const laid = document.nodes[id]
    if (!laid || laid.width !== size.width || laid.height !== size.height)
      throw new Error('预设尺寸未能按原样应用到当前画板')
  })
  if (result.status === 'rejected') return { ok: false as const, error: result.message || '画板尺寸未应用' }
  if (result.status !== 'committed' && result.status !== 'unchanged')
    return { ok: false as const, error: '画板尺寸未应用' }
  if (result.status === 'committed' && editor.state.frameCrop === id) editor.set({ frameCrop: null })
  return { ok: true as const }
}
