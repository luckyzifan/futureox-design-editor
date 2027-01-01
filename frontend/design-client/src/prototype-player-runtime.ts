import { nestedPrototypeScroll, nestedPrototypeView } from './prototype-nested-scroll'
import { sketchVisibility } from './sketch-visibility'
import { allParents, type SceneEntry } from './geometry'
import type { Bounds, DesignDocument, Point } from './model'
import { unwindMaintainedInteractions, type PrototypeState } from './prototype'

export type SketchVisibilityMap = Map<string, { mode: 'show' | 'hide' | 'toggle'; trigger: 'hover' | 'press' | 'both' }>

type ScrollPoint = { left: number; top: number }
export function scalePrototypeScroll(point: ScrollPoint, scale: number): ScrollPoint {
  return { left: point.left * scale, top: point.top * scale }
}
export function dividePrototypeScroll(point: ScrollPoint, scale: number): ScrollPoint {
  return { left: point.left / scale, top: point.top / scale }
}
export function capturePrototypeScroll(
  host: HTMLElement | null,
  zoom: number,
  css: { current: ScrollPoint },
  design: { current: ScrollPoint },
): ScrollPoint {
  if (!host) return css.current
  const position = { left: host.scrollLeft, top: host.scrollTop }
  css.current = position
  design.current = dividePrototypeScroll(position, zoom)
  return position
}

export function collectSketchVisibilityRules(doc: DesignDocument): SketchVisibilityMap {
  const rules: SketchVisibilityMap = new Map()
  for (const node of Object.values(doc.nodes)) {
    const rule = sketchVisibility(doc, node.id) ??
      (node.instanceOrigin && sketchVisibility(doc, node.instanceOrigin.source)) ??
      (node.instance && sketchVisibility(doc, node.instance.componentId))
    if (rule) rules.set(node.id, rule)
  }
  return rules
}

export function sameSketchVisibilityRules(a: SketchVisibilityMap, b: SketchVisibilityMap): boolean {
  if (a.size !== b.size) return false
  for (const [id, rule] of a) {
    const other = b.get(id)
    if (!other || other.mode !== rule.mode || other.trigger !== rule.trigger) return false
  }
  return true
}

export function applySketchVisibilityRules(
  previousState: PrototypeState,
  rules: SketchVisibilityMap,
  previousRules: SketchVisibilityMap,
  doc: DesignDocument,
): PrototypeState {
  const nextSketch = { ...(previousState.sketchSelfVisibility ?? {}) }
  const nextLayer = { ...(previousState.layerVisibility ?? {}) }
  let updated = false
  for (const [id, rule] of rules) {
    const old = previousRules.get(id)
    if (old?.mode === rule.mode && old.trigger === rule.trigger) continue
    nextSketch[id] = true
    nextLayer[id] = rule.mode === 'show' ? false : (doc.nodes[id]?.visible ?? true)
    updated = true
  }
  for (const id of Object.keys(nextSketch)) {
    if (rules.has(id)) continue
    delete nextSketch[id]
    delete nextLayer[id]
    updated = true
  }
  return updated ? { ...previousState, sketchSelfVisibility: nextSketch, layerVisibility: nextLayer } : previousState
}

/** The authored graph stays strict. Runtime values are session state and may
 * outlive an authored variable or mode during inline preview. Drop only stale
 * references before rendering against the new document; never mutate either. */
export function pruneDeletedPrototypeVariables(state: PrototypeState, doc: DesignDocument): PrototypeState {
  const system = doc.designSystem
  const collectionFor = (id: string, colId?: string) => {
    const variable = system?.variables[id]
    if (!variable || !system?.collections[variable.collection]) return undefined
    if (colId && colId !== variable.collection) return system.collections[colId]
    return system.collections[variable.collection]
  }
  const validMode = (id: string, mode: string, colId?: string) => !!collectionFor(id, colId)?.modes.includes(mode)
  let changed = false
  const keep = <T,>(map: Record<string, T> | undefined, valid: (id: string, value: T) => boolean) => {
    if (!map) return map
    const entries = Object.entries(map)
    const surviving = entries.filter(([id, value]) => valid(id, value))
    if (surviving.length === entries.length) return map
    changed = true
    return Object.fromEntries(surviving)
  }
  const values = keep(state.values, id => {
    const colId = state.valueCollections?.[id]
    return !!collectionFor(id, colId) &&
      (state.valueModes?.[id] === undefined || validMode(id, state.valueModes[id], colId))
  }) ?? state.values
  const valueModes = keep(state.valueModes, (id, mode) => Object.hasOwn(values, id) && validMode(id, mode, state.valueCollections?.[id]))
  const valueCollections = keep(state.valueCollections, (id, colId) => Object.hasOwn(values, id) && !!collectionFor(id, colId))
  const validCollectionMode = (id: string, mode: string) => !!system?.collections[id]?.modes.includes(mode)
  const activeModes = keep(state.activeModes, validCollectionMode)
  let nodeVariableModes = state.nodeVariableModes
  if (nodeVariableModes) {
    for (const [id, modes] of Object.entries(nodeVariableModes)) {
      const surviving = Object.hasOwn(doc.nodes, id) ? keep(modes, validCollectionMode) : undefined
      if (surviving === modes && Object.keys(modes).length) continue
      if (nodeVariableModes === state.nodeVariableModes) nodeVariableModes = { ...nodeVariableModes }
      if (surviving && Object.keys(surviving).length) nodeVariableModes[id] = surviving
      else delete nodeVariableModes[id]
      changed = true
    }
    if (!Object.keys(nodeVariableModes).length) nodeVariableModes = undefined
  }
  let modeValues = state.modeValues
  if (modeValues) {
    const next: NonNullable<PrototypeState['modeValues']> = {}
    let modesChanged = false
    for (const [id, modes] of Object.entries(modeValues)) {
      if (!collectionFor(id)) { modesChanged = true; continue }
      const surviving = Object.entries(modes).filter(([mode]) => validMode(id, mode))
      if (surviving.length !== Object.keys(modes).length) modesChanged = true
      if (surviving.length) next[id] = surviving.length === Object.keys(modes).length ? modes : Object.fromEntries(surviving)
      else modesChanged = true
    }
    if (modesChanged) { modeValues = next; changed = true }
  }
  let collectionModeValues = state.collectionModeValues
  if (collectionModeValues) {
    const next: NonNullable<PrototypeState['collectionModeValues']> = {}
    let colModesChanged = false
    for (const [id, byCol] of Object.entries(collectionModeValues)) {
      if (!collectionFor(id)) { colModesChanged = true; continue }
      const nextByCol: Record<string, Record<string, string | number | boolean>> = {}
      let varChanged = false
      for (const [colId, modes] of Object.entries(byCol)) {
        if (!collectionFor(id, colId)) { varChanged = true; continue }
        const surviving = Object.entries(modes).filter(([mode]) => validMode(id, mode, colId))
        if (surviving.length !== Object.keys(modes).length) varChanged = true
        if (surviving.length) nextByCol[colId] = surviving.length === Object.keys(modes).length ? modes : Object.fromEntries(surviving)
        else varChanged = true
      }
      if (Object.keys(nextByCol).length) next[id] = varChanged ? nextByCol : byCol
      if (varChanged) colModesChanged = true
    }
    if (colModesChanged) { collectionModeValues = next; changed = true }
  }
  return changed ? { ...state, values, valueModes, valueCollections, activeModes, nodeVariableModes, modeValues, collectionModeValues } : state
}

export function pruneDeletedOverlays(previousState: PrototypeState, doc: DesignDocument): PrototypeState {
  if (!previousState.overlays.some(id => !doc.nodes[id])) return previousState
  const removed: string[] = []
  const overlays: string[] = []
  const overlayPositions: NonNullable<PrototypeState['overlayPositions']> = []
  previousState.overlays.forEach((id, index) => {
    if (!doc.nodes[id]) { removed.push(id); return }
    overlays.push(id)
    overlayPositions.push(previousState.overlayPositions?.[index])
  })
  const next: PrototypeState = {
    ...previousState,
    overlays,
    // Keep every retained overlay aligned with its original position slot.
    overlayPositions: overlayPositions.some(Boolean) ? overlayPositions : undefined,
  }
  if (previousState.maintainedInteractions) next.maintainedInteractions = structuredClone(previousState.maintainedInteractions)
  if (previousState.layerVisibility) next.layerVisibility = { ...previousState.layerVisibility }
  if (previousState.instanceStates) next.instanceStates = structuredClone(previousState.instanceStates)
  unwindMaintainedInteractions(doc, next, removed)
  return next
}

export function hoverOverlayLeaveSource(
  related: EventTarget | null,
  id: string,
  position: NonNullable<PrototypeState['overlayPositions']>[number] | undefined,
  defaultSource?: string,
): string | undefined {
  if (!position?.sketchHold && !position?.figmaHold) return undefined
  const target = related as HTMLElement | null
  if (target?.closest?.(`[data-prototype-overlay="${id}"]`)) return undefined
  const source = position.sketchHold ? position.sketchSource : position.triggerId
  if (source && target?.closest?.(`[data-prototype-owner="${source}"]`)) return undefined
  return source ?? defaultSource
}

export function installPrototypePointerPan(options: {
  host: HTMLElement
  panScene: { current: { nested: ReturnType<typeof nestedPrototypeView>; entries: readonly SceneEntry[] } }
  pageMoved: (id: string) => void
  frame: Pick<Bounds, 'x' | 'y'>
  zoom: number
  blocked: boolean
  deviceFrameCrop: boolean
  deviceFrameLeft: number
  deviceFrameTop: number
  canDragMainX: boolean
  canDragMainY: boolean
  nestedOffsetsRef: { current: Record<string, Point> }
  setNestedOffsets: (next: Record<string, Point>) => void
  setScrollPosition: (next: { left: number; top: number }) => void
}): () => void {
  const { host, panScene, pageMoved, frame, zoom, blocked, deviceFrameCrop, deviceFrameLeft, deviceFrameTop,
    canDragMainX, canDragMainY, nestedOffsetsRef, setNestedOffsets, setScrollPosition } = options
  if (!canDragMainX && !canDragMainY && !panScene.current.nested.ranges.size) return () => {}
  let drag: { id: number; x: number; y: number; moved: boolean } | null = null
  const down = (event: globalThis.PointerEvent) => {
    if (event.button !== 0 || blocked || event.pointerType === 'touch') return
    const target = event.target as Element | null
    if (target?.closest?.('.prototype-hotspot,button,input,select,textarea,a,[data-prototype-overlay]')) return
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
  }
  const move = (event: globalThis.PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return
    if (blocked) { drag = null; return }
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 3) return
      drag.moved = true
      host.setPointerCapture?.(event.pointerId)
    }
    event.preventDefault()
    drag.x = event.clientX
    drag.y = event.clientY
    // Read the updated geometry without dropping capture on every scroll.
    const { nested, entries } = panScene.current
    let consumed = false
    if (nested.ranges.size && !blocked) {
      const rect = host.getBoundingClientRect()
      const point = {
        x: frame.x + (event.clientX - rect.left - (deviceFrameCrop ? deviceFrameLeft : 0) + host.scrollLeft) / zoom,
        y: frame.y + (event.clientY - rect.top - (deviceFrameCrop ? deviceFrameTop : 0) + host.scrollTop) / zoom,
      }
      const moved = nestedPrototypeScroll(nested, entries, point, { x: -dx / zoom, y: -dy / zoom }, nestedOffsetsRef.current)
      if (moved) {
        const next = { ...nestedOffsetsRef.current, [moved.id]: { x: moved.x, y: moved.y } }
        nestedOffsetsRef.current = next
        setNestedOffsets(next)
        pageMoved(moved.id)
        consumed = true
      }
    }
    if (!consumed && (canDragMainX || canDragMainY)) {
      if (canDragMainX) host.scrollLeft = Math.max(0, host.scrollLeft - dx)
      if (canDragMainY) host.scrollTop = Math.max(0, host.scrollTop - dy)
      setScrollPosition({ left: host.scrollLeft, top: host.scrollTop })
    }
  }
  const up = (event: globalThis.PointerEvent) => {
    if (drag?.id === event.pointerId) drag = null
  }
  const blur = () => { drag = null }
  window.addEventListener('blur', blur)
  host.addEventListener('lostpointercapture', up)
  host.addEventListener('pointerdown', down)
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
  return () => {
    window.removeEventListener('blur', blur)
    host.removeEventListener('lostpointercapture', up)
    host.removeEventListener('pointerdown', down)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
  }
}

/** Reveal the current inline preview screen in the canvas, marking any
 * cross-page jump so the editor's page-switch effect does not unmount the
 * active mini-preview (#6711). */
export function followInlinePrototypeFrame(
  editor: {
    state: { doc: DesignDocument; page: string }
    switchPage: (page: string) => boolean
    select: (ids: string[]) => void
    requestReveal: (ids: string[]) => void
  },
  id: string,
  followPageRef: { current: string | null },
) {
  const doc = editor.state.doc
  if (!doc.nodes[id]) return
  const parents = allParents(doc)
  let page = id
  while (parents.has(page)) page = parents.get(page) ?? page
  if (page !== editor.state.page && doc.pages.some(item => item.id === page)) {
    followPageRef.current = page
    if (!editor.switchPage(page)) {
      followPageRef.current = null
      return
    }
  }
  editor.select([id])
  editor.requestReveal([id])
}
