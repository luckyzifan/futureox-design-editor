import { scene } from './geometry'
import type { Bounds, DesignDocument, DesignNode } from './model'
import { assignFixedToViewport, prototypeFrameView } from './prototype'
import {
  DEVICE_FRAME_PRESETS,
  DEVICE_SHELL_COLORS,
  isDeviceFramePresetId,
  orientDeviceFrame,
  resolveDeviceFrame,
  type DeviceFramePreset,
  type DeviceFramePresetId,
  type DeviceOrientation,
  type DeviceShellColor,
  type DeviceShellColorId,
} from './prototype-device'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

export type PrototypeScrollBehavior = 'scroll' | 'fixed' | 'sticky'

export const PROTOTYPE_SCROLL_BEHAVIOR_KEY = 'prototypeScrollBehavior'
export const PROTOTYPE_OVERLAY_BACKDROP_KEY = 'prototypeOverlayBackdrop'
export const PROTOTYPE_DEVICE_PRESET_KEY = 'prototypeDevicePreset'
export const PROTOTYPE_DEVICE_ORIENTATION_KEY = 'prototypeDeviceOrientation'
export const PROTOTYPE_BACKGROUND_COLOR_KEY = 'prototypeBackgroundColor'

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
    assignFixedToViewport(node, true, doc)
    setNodeBinding(doc, node, PROTOTYPE_SCROLL_BEHAVIOR_KEY, undefined)
    if (doc.schemaVersion < 37) doc.schemaVersion = 37
    return
  }
  assignFixedToViewport(node, false, doc)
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

export function readAuthoredOverlayBackdropConfig(
  doc: DesignDocument,
  node: DesignNode | undefined,
): OverlayBackdropConfig | null {
  const raw = node ? readSketchNodeBinding(doc, node, PROTOTYPE_OVERLAY_BACKDROP_KEY) : undefined
  if (!raw) return null
  return readOverlayBackdropConfig(doc, node)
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

/** Mirrors the kernel's ID-first match and unique name/kind fallback within
 * each pair of matched parents. Unmatched branches dissolve as a whole. */
export function smartAnimateMatchedLayers(
  doc: DesignDocument,
  fromFrameId: string | undefined,
  toFrameId: string | undefined,
): SmartAnimateMatchSummary {
  if (!fromFrameId || !toFrameId || fromFrameId === toFrameId) {
    return { matchedNames: [], onlyInFrom: [], onlyInTo: [] }
  }
  const from = doc.nodes[fromFrameId], to = doc.nodes[toFrameId]
  if (!from || !to) return { matchedNames: [], onlyInFrom: [], onlyInTo: [] }
  const matchedNames: string[] = []
  const onlyInFrom = new Set<string>(), onlyInTo = new Set<string>()
  const children = (node: DesignNode) => node.children.flatMap(id => doc.nodes[id] ? [doc.nodes[id]] : [])
  const keyFor = (node: DesignNode) => JSON.stringify([node.name, node.kind])
  const unmatched = (start: DesignNode, names: Set<string>) => {
    const pending = [start]
    while (pending.length) {
      const node = pending.pop()!
      if (node.name) names.add(node.name)
      pending.push(...children(node).reverse())
    }
  }
  const compare = (oldParent: DesignNode, newParent: DesignNode) => {
    const prior = children(oldParent)
    const nextChildren = children(newParent)
    const remaining = new Map(nextChildren.map(node => [node.id, node]))
    const matches = new Map<number, DesignNode>()
    const unmatchedOld: number[] = []
    for (let index = 0; index < prior.length; index++) {
      const node = prior[index]
      const sameId = remaining.get(node.id)
      if (sameId) {
        remaining.delete(node.id)
        matches.set(index, sameId)
      } else unmatchedOld.push(index)
    }
    const oldGroups = new Map<string, number[]>()
    for (const index of unmatchedOld) {
      const node = prior[index]
      if (!node.name) continue
      const key = keyFor(node)
      const group = oldGroups.get(key) ?? []
      group.push(index)
      oldGroups.set(key, group)
    }
    const newGroups = new Map<string, DesignNode[]>()
    for (const node of nextChildren) {
      if (!remaining.has(node.id) || !node.name) continue
      const key = keyFor(node)
      const group = newGroups.get(key) ?? []
      group.push(node)
      newGroups.set(key, group)
    }
    for (const [key, indexes] of oldGroups) {
      const candidates = newGroups.get(key)
      if (!candidates) continue
      let cursor = 0
      for (const oldIndex of indexes) {
        while (cursor < candidates.length && !remaining.has(candidates[cursor].id)) cursor++
        if (cursor >= candidates.length) break
        const matched = candidates[cursor++]
        remaining.delete(matched.id)
        matches.set(oldIndex, matched)
      }
    }
    for (let index = 0; index < prior.length; index++) {
      const node = prior[index]
      const matched = matches.get(index)
      if (!matched) {
        unmatched(node, onlyInFrom)
        continue
      }
      if (node.name) matchedNames.push(node.name)
      compare(node, matched)
    }
    for (const node of remaining.values()) unmatched(node, onlyInTo)
  }
  compare(from, to)
  return { matchedNames, onlyInFrom: [...onlyInFrom], onlyInTo: [...onlyInTo] }
}

export {
  DEVICE_FRAME_PRESETS,
  DEVICE_SHELL_COLORS,
  orientDeviceFrame,
  resolveDeviceFrame,
  type DeviceFramePreset,
  type DeviceFramePresetId,
  type DeviceOrientation,
  type DeviceShellColor,
  type DeviceShellColorId,
}

export function readPrototypeDevicePreset(
  doc: DesignDocument,
  node: DesignNode | undefined,
): DeviceFramePresetId {
  const raw = node ? readSketchNodeBinding(doc, node, PROTOTYPE_DEVICE_PRESET_KEY) : undefined
  if (isDeviceFramePresetId(raw)) {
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

export function readPrototypeDeviceOrientation(
  doc: DesignDocument,
  node: DesignNode | undefined,
): DeviceOrientation {
  const raw = node ? readSketchNodeBinding(doc, node, PROTOTYPE_DEVICE_ORIENTATION_KEY) : undefined
  return raw === 'landscape' || raw === 'CCW_90' ? 'landscape' : 'portrait'
}

export function writePrototypeDeviceOrientation(
  doc: DesignDocument,
  node: DesignNode,
  orientation: DeviceOrientation,
) {
  setNodeBinding(doc, node, PROTOTYPE_DEVICE_ORIENTATION_KEY, orientation === 'landscape' ? 'landscape' : undefined)
}

export type PresentationBackdropId = 'dark' | 'slate' | 'light' | 'white'
