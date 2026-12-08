import { scene } from './geometry'
import type { Bounds, DesignDocument, DesignNode } from './model'
import { assignFixedToViewport, prototypeFrameView } from './prototype'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

export type PrototypeScrollBehavior = 'scroll' | 'fixed' | 'sticky'

export const PROTOTYPE_SCROLL_BEHAVIOR_KEY = 'prototypeScrollBehavior'
export const PROTOTYPE_OVERLAY_BACKDROP_KEY = 'prototypeOverlayBackdrop'
export const PROTOTYPE_DEVICE_PRESET_KEY = 'prototypeDevicePreset'

const HEX_COLOR = /^#[0-9a-f]{6}$/i

export type OverlayBackdropConfig = {
  color: string
  opacity: number
  closeOnOutsideClick: boolean
}

export const DEFAULT_OVERLAY_BACKDROP: Readonly<OverlayBackdropConfig> = Object.freeze({
  color: '#000000',
  opacity: 0.35,
  closeOnOutsideClick: true,
})

function setNodeBinding(doc: DesignDocument, node: DesignNode, key: string, value: string | undefined) {
  if (value === undefined) {
    deleteSketchNodeBinding(doc, node, key)
    return
  }
  setSketchNodeBinding(doc, node, key, value)
}

export function readPrototypeScrollBehavior(
  doc: DesignDocument,
  node: DesignNode | undefined,
): PrototypeScrollBehavior {
  if (!node) return 'scroll'
  if (node.fixedToViewport === true) return 'fixed'
  if (readSketchNodeBinding(doc, node, PROTOTYPE_SCROLL_BEHAVIOR_KEY) === 'sticky') return 'sticky'
  return 'scroll'
}

export function writePrototypeScrollBehavior(
  doc: DesignDocument,
  node: DesignNode,
  behavior: PrototypeScrollBehavior,
) {
  if (behavior === 'fixed') {
    assignFixedToViewport(node, true)
    setNodeBinding(doc, node, PROTOTYPE_SCROLL_BEHAVIOR_KEY, undefined)
    if (doc.schemaVersion < 37) doc.schemaVersion = 37
    return
  }
  assignFixedToViewport(node, false)
  if (behavior === 'sticky') {
    setNodeBinding(doc, node, PROTOTYPE_SCROLL_BEHAVIOR_KEY, 'sticky')
  } else {
    setNodeBinding(doc, node, PROTOTYPE_SCROLL_BEHAVIOR_KEY, undefined)
  }
}

/** Exact sticky viewport position in world units relative to the frame's top edge.
 * - Before scroll reaches `naturalTop`, the layer scrolls normally (`naturalTop - scrollTop`).
 * - While `naturalTop <= scrollTop <= maxTop`, the layer sticks to `0` (top of viewport).
 * - Past `maxTop`, the parent container's bottom edge pushes the layer upward (`maxTop - scrollTop`). */
export function computeStickyScreenTop(naturalTop: number, maxTop: number, scrollTopWorld: number): number {
  const effectiveMax = Math.max(naturalTop, maxTop)
  return Math.max(naturalTop - scrollTopWorld, Math.min(0, effectiveMax - scrollTopWorld))
}

export type StickyLayerView = {
  id: string
  document: DesignDocument
  pageId: string
  naturalTop: number
  maxTop: number
  bounds: Bounds
  descendantIds: Set<string>
}

export type PrototypeStickySplit = {
  main: DesignDocument
  layers: StickyLayerView[]
  ids: Set<string>
}

/** Splits sticky layers out of a scrolling frame so each sticky subtree can be
 * composited at its clamped viewport Y offset while keeping exact kernel rendering. */
export function prototypeStickyViews(
  doc: DesignDocument,
  baseMain: DesignDocument,
  root: string,
  allowOverflow = false,
  nested = false,
): PrototypeStickySplit | null {
  if (!doc.nodes[root]) return null
  const stickyRoots: string[] = []
  const visit = (id: string) => {
    const node = doc.nodes[id]
    if (!node || !node.visible) return
    if (readPrototypeScrollBehavior(doc, node) === 'sticky') {
      stickyRoots.push(id)
      return
    }
    if (nested && node.kind === 'frame' && node.prototypeOverflow && node.prototypeOverflow !== 'none') return
    node.children.forEach(visit)
  }
  doc.nodes[root].children.forEach(visit)
  if (!stickyRoots.length) return null

  const base = prototypeFrameView(doc, root, allowOverflow)
  const entries = scene(doc, base.pageId)
  const entryMap = new Map(entries.map(e => [e.id, e]))
  const rootEntry = entryMap.get(root)
  if (!rootEntry) return null

  const parents = new Map<string, string>()
  for (const page of doc.pages) for (const id of page.children) parents.set(id, page.id)
  for (const node of Object.values(doc.nodes)) for (const id of node.children) parents.set(id, node.id)

  const mainNodes = { ...baseMain.nodes }
  const allStickyIds = new Set<string>()
  const layers: StickyLayerView[] = []

  for (const topId of stickyRoots) {
    const entry = entryMap.get(topId)
    if (!entry) continue
    const subtree = new Set<string>()
    const collect = (id: string) => {
      subtree.add(id)
      allStickyIds.add(id)
      doc.nodes[id]?.children.forEach(collect)
    }
    collect(topId)

    const keep = new Set(subtree)
    for (let at = parents.get(topId); at; at = parents.get(at)) keep.add(at)

    const layerNodes = { ...base.document.nodes }
    for (const id of Object.keys(layerNodes)) {
      if (!keep.has(id)) layerNodes[id] = { ...layerNodes[id], visible: false }
      else if (!subtree.has(id)) layerNodes[id] = { ...layerNodes[id], fills: [], strokes: [], effects: [] }
    }
    mainNodes[topId] = { ...mainNodes[topId], visible: false }

    const transparentPages = base.document.pages.map(page =>
      page.id === base.pageId ? { ...page, background: 'rgba(0,0,0,0)' } : page,
    )

    const parentId = parents.get(topId)
    const parentBounds = (parentId && entryMap.get(parentId)?.bounds) || rootEntry.bounds
    const naturalTop = entry.bounds.y - rootEntry.bounds.y
    const parentBottomLimit = parentBounds.y + parentBounds.height - rootEntry.bounds.y - entry.bounds.height
    const maxTop = parentId === root ? Number.POSITIVE_INFINITY : Math.max(naturalTop, parentBottomLimit)

    layers.push({
      id: topId,
      document: { ...base.document, nodes: layerNodes, pages: transparentPages },
      pageId: base.pageId,
      naturalTop,
      maxTop,
      bounds: entry.bounds,
      descendantIds: subtree,
    })
  }

  if (!layers.length) return null
  return {
    main: { ...baseMain, nodes: mainNodes },
    layers,
    ids: allStickyIds,
  }
}

export function readOverlayBackdropConfig(
  doc: DesignDocument,
  node: DesignNode | undefined,
): OverlayBackdropConfig {
  const raw = node ? readSketchNodeBinding(doc, node, PROTOTYPE_OVERLAY_BACKDROP_KEY) : undefined
  if (!raw) return { ...DEFAULT_OVERLAY_BACKDROP }
  try {
    const parsed = JSON.parse(raw) as Partial<OverlayBackdropConfig>
    const color = typeof parsed.color === 'string' && HEX_COLOR.test(parsed.color)
      ? parsed.color
      : DEFAULT_OVERLAY_BACKDROP.color
    const opacity = typeof parsed.opacity === 'number' && Number.isFinite(parsed.opacity)
      ? Math.max(0, Math.min(1, parsed.opacity))
      : DEFAULT_OVERLAY_BACKDROP.opacity
    const closeOnOutsideClick = typeof parsed.closeOnOutsideClick === 'boolean'
      ? parsed.closeOnOutsideClick
      : DEFAULT_OVERLAY_BACKDROP.closeOnOutsideClick
    return { color, opacity, closeOnOutsideClick }
  } catch {
    return { ...DEFAULT_OVERLAY_BACKDROP }
  }
}

export function writeOverlayBackdropConfig(
  doc: DesignDocument,
  node: DesignNode,
  patch: Partial<OverlayBackdropConfig>,
) {
  const current = readOverlayBackdropConfig(doc, node)
  const next: OverlayBackdropConfig = {
    color: patch.color && HEX_COLOR.test(patch.color) ? patch.color : current.color,
    opacity: patch.opacity !== undefined && Number.isFinite(patch.opacity)
      ? Math.max(0, Math.min(1, Math.round(patch.opacity * 100) / 100))
      : current.opacity,
    closeOnOutsideClick: patch.closeOnOutsideClick ?? current.closeOnOutsideClick,
  }
  const isDefault =
    next.color.toLowerCase() === DEFAULT_OVERLAY_BACKDROP.color &&
    Math.abs(next.opacity - DEFAULT_OVERLAY_BACKDROP.opacity) < 1e-6 &&
    next.closeOnOutsideClick === DEFAULT_OVERLAY_BACKDROP.closeOnOutsideClick
  setNodeBinding(doc, node, PROTOTYPE_OVERLAY_BACKDROP_KEY, isDefault ? undefined : JSON.stringify(next))
}

export function formatOverlayBackdropCss(color: string, opacity: number): string {
  const hex = HEX_COLOR.test(color) ? color : DEFAULT_OVERLAY_BACKDROP.color
  const clamped = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : DEFAULT_OVERLAY_BACKDROP.opacity
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r}, ${g}, ${b}, ${Math.round(clamped * 1000) / 1000})`
}

export type SmartAnimateMatchSummary = {
  matchedNames: string[]
  onlyInFrom: string[]
  onlyInTo: string[]
}

/** Identifies descendant layers with matching names across two artboards/frames,
 * mirroring the kernel's Smart Animate name-based interpolation matcher. */
export function smartAnimateMatchedLayers(
  doc: DesignDocument,
  fromFrameId: string | undefined,
  toFrameId: string | undefined,
): SmartAnimateMatchSummary {
  if (!fromFrameId || !toFrameId || fromFrameId === toFrameId) {
    return { matchedNames: [], onlyInFrom: [], onlyInTo: [] }
  }
  const collectNames = (rootId: string): Set<string> => {
    const names = new Set<string>()
    const root = doc.nodes[rootId]
    if (!root) return names
    const walk = (id: string) => {
      const node = doc.nodes[id]
      if (!node) return
      const trimmed = node.name.trim()
      if (trimmed) names.add(trimmed)
      node.children.forEach(walk)
    }
    root.children.forEach(walk)
    return names
  }
  const fromNames = collectNames(fromFrameId)
  const toNames = collectNames(toFrameId)
  const matchedNames: string[] = []
  const onlyInFrom: string[] = []
  const onlyInTo: string[] = []
  for (const name of fromNames) {
    if (toNames.has(name)) matchedNames.push(name)
    else onlyInFrom.push(name)
  }
  for (const name of toNames) {
    if (!fromNames.has(name)) onlyInTo.push(name)
  }
  return { matchedNames, onlyInFrom, onlyInTo }
}

export type DeviceFramePresetId =
  | 'none'
  | 'auto'
  | 'iphone-16-pro'
  | 'ipad-pro-11'
  | 'macbook-pro-14'
  | 'desktop-1440'

export type DeviceFramePreset = {
  id: Exclude<DeviceFramePresetId, 'auto'>
  zh: string
  en: string
  category: 'none' | 'phone' | 'tablet' | 'laptop' | 'desktop'
  width: number
  height: number
  bezelPx: number
  outerRadius: number
  screenRadius: number
  notch: 'island' | 'camera' | 'browser' | 'none'
  hasChin?: boolean
}

export const DEVICE_FRAME_PRESETS: readonly DeviceFramePreset[] = [
  {
    id: 'none',
    zh: '无设备外框',
    en: 'No device frame',
    category: 'none',
    width: 0,
    height: 0,
    bezelPx: 0,
    outerRadius: 0,
    screenRadius: 0,
    notch: 'none',
  },
  {
    id: 'iphone-16-pro',
    zh: 'iPhone 16 Pro',
    en: 'iPhone 16 Pro',
    category: 'phone',
    width: 393,
    height: 852,
    bezelPx: 14,
    outerRadius: 46,
    screenRadius: 34,
    notch: 'island',
  },
  {
    id: 'ipad-pro-11',
    zh: 'iPad Pro 11"',
    en: 'iPad Pro 11"',
    category: 'tablet',
    width: 834,
    height: 1194,
    bezelPx: 18,
    outerRadius: 30,
    screenRadius: 16,
    notch: 'camera',
  },
  {
    id: 'macbook-pro-14',
    zh: 'MacBook Pro 14"',
    en: 'MacBook Pro 14"',
    category: 'laptop',
    width: 1512,
    height: 982,
    bezelPx: 14,
    outerRadius: 16,
    screenRadius: 6,
    notch: 'camera',
    hasChin: true,
  },
  {
    id: 'desktop-1440',
    zh: '桌面浏览器',
    en: 'Desktop Browser',
    category: 'desktop',
    width: 1440,
    height: 900,
    bezelPx: 8,
    outerRadius: 12,
    screenRadius: 4,
    notch: 'browser',
  },
]

export function resolveDeviceFrame(
  presetId: DeviceFramePresetId,
  frameWidth: number,
  frameHeight: number,
): DeviceFramePreset {
  if (presetId !== 'auto') {
    return DEVICE_FRAME_PRESETS.find(p => p.id === presetId) ?? DEVICE_FRAME_PRESETS[0]
  }
  if (frameWidth <= 480 && frameHeight >= 560) {
    return DEVICE_FRAME_PRESETS.find(p => p.id === 'iphone-16-pro')!
  }
  if (frameWidth <= 1024 && frameHeight >= 700) {
    return DEVICE_FRAME_PRESETS.find(p => p.id === 'ipad-pro-11')!
  }
  if (frameWidth >= 1100) {
    return DEVICE_FRAME_PRESETS.find(p => p.id === 'macbook-pro-14')!
  }
  return DEVICE_FRAME_PRESETS[0]
}

export function readPrototypeDevicePreset(
  doc: DesignDocument,
  node: DesignNode | undefined,
): DeviceFramePresetId {
  const raw = node ? readSketchNodeBinding(doc, node, PROTOTYPE_DEVICE_PRESET_KEY) : undefined
  if (
    raw === 'none' ||
    raw === 'auto' ||
    raw === 'iphone-16-pro' ||
    raw === 'ipad-pro-11' ||
    raw === 'macbook-pro-14' ||
    raw === 'desktop-1440'
  ) {
    return raw
  }
  return 'none'
}

export function writePrototypeDevicePreset(
  doc: DesignDocument,
  node: DesignNode,
  preset: DeviceFramePresetId,
) {
  setNodeBinding(doc, node, PROTOTYPE_DEVICE_PRESET_KEY, preset === 'none' ? undefined : preset)
}

export type PresentationBackdropId = 'dark' | 'slate' | 'light' | 'white'

export const PRESENTATION_BACKDROPS: readonly { id: PresentationBackdropId; color: string; zh: string; en: string }[] = [
  { id: 'dark', color: '#141519', zh: '深邃黑', en: 'Dark' },
  { id: 'slate', color: '#262933', zh: '石墨灰', en: 'Slate' },
  { id: 'light', color: '#eceef2', zh: '浅灰白', en: 'Light' },
  { id: 'white', color: '#ffffff', zh: '纯白', en: 'White' },
]
