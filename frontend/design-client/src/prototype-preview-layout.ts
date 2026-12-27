import { validColor } from './color'
import { isSketchFrameFillIncludedInExport } from './export-metadata'
import { allParents, multiply, scene } from './geometry'
import type { Bounds, DesignDocument, DesignNode, Matrix } from './model'
import { effectivePrototypeInteractions, type Interaction, type PrototypeAction } from './prototype'
import type { DeviceFramePreset } from './prototype-device'
import { outerPrototypeFrame, prototypeFlowsOnPage } from './prototype-flows'
import { sketchOverlay } from './sketch-overlay'

export type FigmaScaleMode = 'fit' | 'width' | 'fill' | 'actual'

const FIGMA_SCALE_CYCLE: readonly FigmaScaleMode[] = ['fit', 'width', 'actual', 'fill'] as const

export function nextFigmaScaleMode(current: FigmaScaleMode): FigmaScaleMode {
  const index = FIGMA_SCALE_CYCLE.indexOf(current)
  return FIGMA_SCALE_CYCLE[(index + 1) % FIGMA_SCALE_CYCLE.length]
}

function finitePositive(value: number, fallback: number, min = 1): number {
  return Number.isFinite(value) ? Math.max(min, value) : fallback
}

export function computeFigmaPreviewMetrics(input: {
  frameWidth: number
  frameHeight: number
  stageWidth: number
  stageHeight: number
  scaleMode: FigmaScaleMode
  overflow?: DesignNode['prototypeOverflow']
}): { zoom: number; width: number; height: number; percent: number } {
  const fw = finitePositive(input.frameWidth, 1)
  const fh = finitePositive(input.frameHeight, 1)
  const sw = finitePositive(input.stageWidth, 1)
  const sh = finitePositive(input.stageHeight, 1)

  let zoom: number
  switch (input.scaleMode) {
    case 'actual':
      zoom = 1
      break
    case 'width':
      zoom = sw / fw
      break
    case 'fill':
      zoom = Math.max(sw / fw, sh / fh)
      break
    case 'fit':
    default: {
      // Fit is a pure function of the authored frame box and the stage. Scroll
      // overflow changes how content moves, never the fitted scale, so equal
      // frames keep the same zoom when navigating between them (#4856).
      zoom = Math.min(1, sw / fw, sh / fh)
      break
    }
  }

  const clampedZoom = Number.isFinite(zoom) ? Math.max(0.05, Math.min(8, zoom)) : 1
  const width = Math.max(1, Math.min(Math.floor(sw), Math.floor(fw * clampedZoom + 1e-6)))
  const height = Math.max(1, Math.min(Math.floor(sh), Math.floor(fh * clampedZoom + 1e-6)))
  return { zoom: clampedZoom, width, height, percent: Math.max(1, Math.round(clampedZoom * 100)) }
}

/** Scale four authored corner radii into a CSS border-radius shorthand. */
export function previewFrameRadiiCss(radii: readonly number[], zoom: number): string | undefined {
  if (!radii.length || !Number.isFinite(zoom) || zoom <= 0) return undefined
  const scaled = radii.slice(0, 4).map(radius => Math.max(0, Number.isFinite(radius) ? radius : 0) * zoom)
  if (scaled.some(radius => !Number.isFinite(radius))) return undefined
  return scaled.some(radius => radius > 0) ? scaled.map(radius => `${radius}px`).join(' ') : undefined
}

/** Center a cropped frame inside a device viewport without pushing its
 * authoring origin off the top/left edge when it is larger than the screen. */
export function clampFrameOffset(containerSize: number, frameSize: number): number {
  return Math.max(0, Math.round((containerSize - frameSize) / 2))
}

/** Initial present/native stage size matching the fixed player chrome. Layout
 * still measures the real DOM, but starting from the window box keeps the first
 * surface request on the final frame/zoom instead of a stale 900x720 guess. */
export function initialPrototypeViewport(
  sketch: boolean,
  native: boolean,
  hideToolbar: boolean,
  windowWidth?: number,
  windowHeight?: number,
): { width: number; height: number } {
  if (windowWidth === undefined || windowHeight === undefined) return { width: 900, height: 720 }
  if (sketch) {
    return {
      width: Math.max(1, Math.min(4096, windowWidth - (native ? 0 : 64))),
      height: Math.max(1, Math.min(4096, windowHeight - (native ? (hideToolbar ? 0 : 44) : 132))),
    }
  }
  return {
    width: Math.max(160, Math.floor(windowWidth - 40)),
    height: Math.max(120, Math.floor(windowHeight - 132)),
  }
}

/** Initial inline area with the real canvas rect when the host already mounted
 * it, avoiding a second sizing request after the first layout measurement. */
export function initialInlinePreviewArea(
  windowWidth: number | undefined,
  windowHeight: number | undefined,
  canvas?: (PreviewEdges & { width?: number; height?: number }) | null,
): InlinePreviewArea {
  if (windowWidth === undefined || windowHeight === undefined) return computeInlinePreviewArea(1280, 800)
  const width = canvas ? canvas.width ?? canvas.right - canvas.left : 0
  const height = canvas ? canvas.height ?? canvas.bottom - canvas.top : 0
  return computeInlinePreviewArea(windowWidth, windowHeight, canvas && width > 0 && height > 0 ? canvas : undefined)
}

export function computeInitialInlineSize(
  frameWidth: number,
  frameHeight: number,
  windowWidth: number,
  windowHeight: number,
): { width: number; height: number } {
  const fw = finitePositive(frameWidth, 1)
  const fh = finitePositive(frameHeight, 1)
  const safeWindowW = finitePositive(windowWidth, 1280)
  const safeWindowH = finitePositive(windowHeight, 800)
  const chromeW = 24
  const chromeH = 68
  const maxW = Math.max(300, Math.min(620, Math.floor(safeWindowW - 44)))
  const maxH = Math.max(240, Math.min(660, Math.floor(safeWindowH - 166)))
  const availW = Math.max(240, maxW - chromeW)
  const availH = Math.max(160, maxH - chromeH)
  const aspect = fw / fh

  let contentW: number
  let contentH: number
  if (aspect >= 1.25) {
    contentW = Math.min(fw, Math.min(540, availW))
    contentH = Math.round(contentW / aspect)
    if (contentH > availH) {
      contentH = availH
      contentW = Math.round(contentH * aspect)
    }
  } else if (aspect <= 0.75) {
    contentH = Math.min(fh, Math.min(560, availH))
    contentW = Math.round(contentH * aspect)
    if (contentW > availW) {
      contentW = availW
      contentH = Math.round(contentW / aspect)
    }
  } else {
    const scale = Math.min(1, Math.min(440, availW) / fw, Math.min(440, availH) / fh)
    contentW = Math.round(fw * scale)
    contentH = Math.round(fh * scale)
  }

  return {
    width: Math.max(300, Math.min(maxW, contentW + chromeW)),
    height: Math.max(240, Math.min(maxH, contentH + chromeH)),
  }
}

type PreviewEdges = { left: number; top: number; right: number; bottom: number }
export type InlinePreviewArea = PreviewEdges & { defaultBottom: number }

/** Keep the floating controls inside the editor canvas, including when a
 * sidebar changes width while the application window stays the same size. */
export function computeInlinePreviewArea(width: number, height: number, canvas?: PreviewEdges): InlinePreviewArea {
  const usable = canvas && Math.min(width, canvas.right) > Math.max(0, canvas.left) &&
    Math.min(height, canvas.bottom) > Math.max(0, canvas.top) ? canvas : undefined
  const left = Math.round(Math.max(0, usable?.left ?? 0)) + 12
  const top = Math.max(54, Math.round(usable?.top ?? 0) + 12)
  const right = Math.max(left + 1, Math.floor(Math.min(width, usable?.right ?? width)) - 12)
  const bottom = Math.max(top + 1, Math.floor(Math.min(height, usable?.bottom ?? height)) - 12)
  // The default dock keeps the window above the bottom canvas chrome (zoom
  // pill at bottom 48px, floating toolbar below it) instead of covering the
  // pill outright (#4719). Dragging and resizing still use the full area.
  return { left, top, right, bottom, defaultBottom: Math.min(bottom, (usable?.bottom ?? height) - 112) }
}

export function fitInlinePreviewWindow(area: InlinePreviewArea, preferred: { width: number; height: number },
  position: { left: number; top: number } | null) {
  const width = Math.max(1, Math.min(preferred.width, area.right - area.left))
  const dockBottom = position === null && area.defaultBottom > area.top ? area.defaultBottom : area.bottom
  const height = Math.max(1, Math.min(preferred.height, dockBottom - area.top))
  const left = Math.max(area.left, Math.min(area.right - width, position?.left ?? area.right - width))
  const top = Math.max(area.top, Math.min(dockBottom - height, position?.top ?? area.defaultBottom - height))
  return { left, top, width, height }
}

export type ScaledDeviceMetrics = {
  bezelPx: number
  outerRadius: number
  screenRadius: number
  islandWidth: number
  islandHeight: number
  islandTop: number
  cameraSize: number
  cameraTop: number
  browserDotSize: number
  browserBarPaddingBottom: number
  chinHeight: number
  chinMarginTop: number
}

export function scaleDeviceMetrics(device: DeviceFramePreset, zoom: number): ScaledDeviceMetrics {
  const safeZoom = Number.isFinite(zoom) ? zoom : 1
  const s = Math.max(0.35, Math.min(1, safeZoom))
  return {
    bezelPx: device.bezelPx && Number.isFinite(device.bezelPx) ? Math.max(4, Math.round(device.bezelPx * s)) : 0,
    outerRadius: device.outerRadius && Number.isFinite(device.outerRadius) ? Math.max(6, Math.round(device.outerRadius * s)) : 0,
    screenRadius: device.screenRadius && Number.isFinite(device.screenRadius) ? Math.max(3, Math.round(device.screenRadius * s)) : 0,
    islandWidth: Math.max(32, Math.round(84 * s)),
    islandHeight: Math.max(9, Math.round(22 * s)),
    islandTop: Math.max(4, Math.round(10 * s)),
    cameraSize: Math.max(4, Math.round(8 * s)),
    cameraTop: Math.max(3, Math.round(6 * s)),
    browserDotSize: Math.max(5, Math.round(9 * s)),
    browserBarPaddingBottom: Math.max(4, Math.round(8 * s)),
    chinHeight: Math.max(6, Math.round(14 * s)),
    chinMarginTop: Math.max(3, Math.round(8 * s)),
  }
}

function isOpaqueSolidColor(color: unknown): boolean {
  if (typeof color !== 'string') return false
  const trimmed = color.trim()
  if (/^#[0-9a-f]{6}(?:ff)?$/i.test(trimmed)) return true
  if (/^#[0-9a-f]{3}f?$/i.test(trimmed)) return true
  if (!trimmed.startsWith('color(') || !trimmed.endsWith(')') || !validColor(trimmed, true)) return false
  const parts = trimmed.slice(6, -1).replaceAll('/', ' / ').trim().split(/\s+/)
  return parts.length === 4 || (parts.length === 6 && parts[4] === '/' && Number(parts[5]) >= 1)
}

export function shouldUseTransparentOverlay(
  doc: DesignDocument,
  node: DesignNode | undefined,
  sketch: boolean,
): boolean {
  if (!node) return false
  const omit = sketch && !isSketchFrameFillIncludedInExport(doc, node)
  const nonDefaultNodeBlend = !!node.blend && node.blend !== 'normal' && node.blend !== 'pass-through'
  return (
    omit ||
    nonDefaultNodeBlend ||
    node.opacity !== 1 ||
    node.radii.some(v => v > 0) ||
    !node.fills.some(fill =>
      fill.kind === 'solid' &&
      fill.visible &&
      fill.opacity === 1 &&
      isOpaqueSolidColor(fill.color) &&
      (!fill.blend || fill.blend === 'normal'),
    )
  )
}

export type SteppablePreviewFrame = { id: string; name: string }

export function orderedPageFrames(
  doc: DesignDocument,
  pageId: string,
  excludeSketchOverlays = false,
  frameOrder: 'ltr' | 'rtl' = 'ltr',
): SteppablePreviewFrame[] {
  const page = doc.pages.find(p => p.id === pageId)
  if (!page) return []
  const ids: string[] = []
  const seen = new Set<string>()
  const fallbackBounds = new Map<string, Bounds>()
  let hasCycle = false
  const identityMatrix: Matrix = [1, 0, 0, 1, 0, 0]
  const collect = (childIds: readonly string[], parentMatrix: Matrix) => {
    for (const id of childIds) {
      if (seen.has(id)) {
        hasCycle = true
        continue
      }
      seen.add(id)
      const n = doc.nodes[id]
      if (!n || n.visible === false) continue
      const world = multiply(parentMatrix, n.transform)
      if (n.kind === 'frame' && !n.instanceOrigin && !n.componentSet) {
        if (excludeSketchOverlays && sketchOverlay(doc, n)) continue
        ids.push(id)
        fallbackBounds.set(id, { x: world[4], y: world[5], width: n.width, height: n.height })
      } else if (n.kind === 'section' && !n.componentSet) {
        collect(n.children, world)
      }
    }
  }
  collect(page.children, identityMatrix)
  if (ids.length <= 1) return ids.map(id => ({ id, name: doc.nodes[id]?.name || '' }))

  let boundsById: Map<string, Bounds>
  if (hasCycle) {
    boundsById = fallbackBounds
  } else {
    try {
      boundsById = new Map(scene(doc, pageId).map(entry => [entry.id, entry.bounds]))
    } catch {
      boundsById = fallbackBounds
    }
  }
  const items = ids.map((id, order) => {
    const n = doc.nodes[id]
    const b = boundsById.get(id) ?? { x: n.transform[4], y: n.transform[5], width: n.width, height: n.height }
    return { id, name: n.name || '', x: b.x, y: b.y, height: Math.max(1, b.height), order }
  })
  items.sort((a, b) => {
    const rowBand = Math.max(40, Math.min(a.height, b.height) * 0.5)
    if (Math.abs(a.y - b.y) > rowBand) return a.y - b.y
    if (Math.abs(a.x - b.x) > 1) return frameOrder === 'rtl' ? b.x - a.x : a.x - b.x
    return a.order - b.order
  })
  return items.map(({ id, name }) => ({ id, name }))
}

/** Figma presentation stepping excludes pure overlay targets and, whenever
 * prototyping connections exist on the page, restricts stepping & frame count
 * to frames reachable within the active flow (#3151). */
export function orderedSteppablePreviewFrames(
  doc: DesignDocument,
  pageId: string,
  currentFrameId: string,
  sketch = false,
  frameOrder: 'ltr' | 'rtl' = 'ltr',
): SteppablePreviewFrame[] {
  const all = orderedPageFrames(doc, pageId, sketch, sketch ? frameOrder : 'ltr')
  if (sketch || all.length <= 1) return all

  const allIds = new Set(all.map(item => item.id))
  const parents = allParents(doc)
  const firstPlayableSectionFrame = (sectionId: string, depth = 0, seenSections = new Set<string>()): string | undefined => {
    if (depth > 64 || seenSections.has(sectionId)) return undefined
    seenSections.add(sectionId)
    const section = doc.nodes[sectionId]
    if (!section || section.visible === false || section.componentSet) return undefined
    for (const cid of section.children) {
      const child = doc.nodes[cid]
      if (!child || child.visible === false) continue
      if (child.kind === 'frame' && !child.instanceOrigin && !child.componentSet && allIds.has(cid)) return cid
    }
    for (const cid of section.children) {
      const child = doc.nodes[cid]
      if (!child || child.visible === false || child.componentSet) continue
      if (child.kind === 'section') {
        const nested = firstPlayableSectionFrame(cid, depth + 1, seenSections)
        if (nested) return nested
      }
    }
    return undefined
  }
  const resolveTargetFrame = (targetId: string | undefined): string | undefined => {
    if (!targetId) return undefined
    const targetNode = doc.nodes[targetId]
    if (!targetNode || targetNode.visible === false || targetNode.componentSet) return undefined
    if (targetNode.kind === 'section') return firstPlayableSectionFrame(targetId)
    const seen = new Set<string>()
    for (let cur: string | undefined = targetId; cur && doc.nodes[cur]; cur = parents.get(cur)) {
      if (seen.has(cur)) return undefined
      seen.add(cur)
    }
    const outer = outerPrototypeFrame(doc, targetId, parents)
    return outer && allIds.has(outer) ? outer : undefined
  }

  const overlayOnlyCandidates = new Set<string>()
  const navigatedTargets = new Set<string>()
  const navEdges = new Map<string, Set<string>>()
  const connect = (from: string, to: string) => {
    let list = navEdges.get(from)
    if (!list) { list = new Set(); navEdges.set(from, list) }
    list.add(to)
  }
  const visitActions = (sourceFrame: string, actions: ReadonlyArray<PrototypeAction> | undefined) => {
    if (!actions) return
    for (const action of actions) {
      if (!action) continue
      if (action.kind === 'if') {
        visitActions(sourceFrame, action.thenActions)
        visitActions(sourceFrame, action.elseActions)
        continue
      }
      if (action.kind === 'navigate' || action.kind === 'swap-with') {
        const dest = resolveTargetFrame(action.target)
        if (dest && allIds.has(dest)) {
          navigatedTargets.add(dest)
          connect(sourceFrame, dest)
        }
      } else if (action.kind === 'overlay' || action.kind === 'swap-overlay') {
        const dest = resolveTargetFrame(action.target)
        if (dest && allIds.has(dest)) overlayOnlyCandidates.add(dest)
      }
    }
  }
  const visitEvents = (sourceFrame: string, events: ReadonlyArray<Interaction> | undefined) => {
    if (!events) return
    for (const event of events) {
      visitActions(sourceFrame, event.actions)
      visitActions(sourceFrame, event.endActions)
    }
  }
  const readOverrideInteractions = (fields: unknown): Interaction[] | undefined => {
    if (!fields || typeof fields !== 'object' || !Object.hasOwn(fields, 'prototypeInteractions')) return undefined
    const raw = (fields as { prototypeInteractions?: unknown }).prototypeInteractions
    return Array.isArray(raw) ? raw as Interaction[] : undefined
  }
  const visitUnmaterializedTemplate = (
    sourceFrame: string,
    templateId: string,
    overrides: Record<string, Record<string, unknown>>,
    coveredKeys: ReadonlySet<string>,
    seenTemplates: Set<string>,
  ) => {
    const template = doc.nodes[templateId]
    if (!template || seenTemplates.has(templateId)) return
    seenTemplates.add(templateId)
    for (const childId of template.children) {
      const child = doc.nodes[childId]
      if (!child) continue
      const key = child.componentKey ?? child.id
      if (!coveredKeys.has(key) && !coveredKeys.has(child.id)) {
        const overrideEvents = readOverrideInteractions(overrides[key] ?? overrides[child.id])
        if (overrideEvents) visitEvents(sourceFrame, overrideEvents)
        else visitEvents(sourceFrame, doc.prototype?.interactions[child.id])
      }
      if (child.instance?.componentId) {
        visitUnmaterializedTemplate(sourceFrame, child.instance.componentId, child.instance.overrides ?? {}, new Set(), seenTemplates)
      }
      visitUnmaterializedTemplate(sourceFrame, child.id, overrides, coveredKeys, seenTemplates)
    }
  }
  const visitedNodes = new Set<string>()
  const walkFrameSubtree = (sourceFrame: string, nodeId: string) => {
    if (visitedNodes.has(nodeId)) return
    visitedNodes.add(nodeId)
    const currentNode = doc.nodes[nodeId]
    if (!currentNode) return
    visitEvents(sourceFrame, effectivePrototypeInteractions(doc, nodeId))
    const materializedKeys = new Set<string>()
    for (const childId of currentNode.children) {
      const child = doc.nodes[childId]
      if (child?.instanceOrigin?.owner === nodeId) {
        materializedKeys.add(child.instanceOrigin.key)
        materializedKeys.add(child.instanceOrigin.source)
      }
      walkFrameSubtree(sourceFrame, childId)
    }
    if (currentNode.instance) {
      const overrides = currentNode.instance.overrides ?? {}
      for (const [key, fields] of Object.entries(overrides)) {
        if (key === '$root' || materializedKeys.has(key)) continue
        const overrideEvents = readOverrideInteractions(fields)
        if (overrideEvents) {
          visitEvents(sourceFrame, overrideEvents)
          materializedKeys.add(key)
        }
      }
      if (currentNode.children.length === 0 && currentNode.instance.componentId) {
        visitUnmaterializedTemplate(sourceFrame, currentNode.instance.componentId, overrides, materializedKeys, new Set())
      }
    }
  }
  for (const item of all) walkFrameSubtree(item.id, item.id)

  const flows = prototypeFlowsOnPage(doc, pageId).filter(flow => allIds.has(flow.startNode))
  const flowStarts = new Set(flows.map(flow => flow.startNode))
  const pureOverlays = new Set<string>()
  for (const id of overlayOnlyCandidates) {
    if (!navigatedTargets.has(id) && !flowStarts.has(id)) pureOverlays.add(id)
  }

  const hasConnections = navEdges.size > 0 || flows.length > 0
  if (!hasConnections) {
    const filtered = all.filter(item => !pureOverlays.has(item.id))
    return filtered.length ? filtered : all
  }

  const reachableFrom = (start: string): Set<string> => {
    const visited = new Set<string>()
    const queue = [start]
    while (queue.length) {
      const id = queue.shift()!
      if (visited.has(id) || pureOverlays.has(id) || !allIds.has(id)) continue
      visited.add(id)
      const next = navEdges.get(id)
      if (next) for (const target of next) if (!visited.has(target)) queue.push(target)
    }
    return visited
  }

  let activeSet: Set<string> | null = null
  if (flows.length > 0) {
    for (const flow of flows) {
      const reach = reachableFrom(flow.startNode)
      if (reach.has(currentFrameId)) { activeSet = reach; break }
    }
    if (!activeSet) {
      activeSet = new Set<string>()
      for (const flow of flows) {
        for (const id of reachableFrom(flow.startNode)) activeSet.add(id)
      }
    }
  } else {
    activeSet = new Set<string>()
    for (const [from, tos] of navEdges.entries()) {
      if (!pureOverlays.has(from)) activeSet.add(from)
      for (const to of tos) if (!pureOverlays.has(to)) activeSet.add(to)
    }
  }

  const filtered = all.filter(item => activeSet!.has(item.id) && !pureOverlays.has(item.id))
  return filtered.length ? filtered : all.filter(item => !pureOverlays.has(item.id))
}

export function resolveInitialFigmaStartNode(
  doc: DesignDocument,
  pageId: string,
  selection: readonly string[],
  explicitStart?: string,
  preferSelection = false,
): string | undefined {
  const parents = allParents(doc)
  const ownerPage = (id: string) => {
    const seen = new Set<string>()
    let cur: string | undefined = id
    while (cur && doc.nodes[cur]) {
      if (seen.has(cur)) return undefined
      seen.add(cur)
      cur = parents.get(cur)
    }
    return cur
  }
  const isPlayableStart = (id: string): boolean => {
    const target = doc.nodes[id]
    if (!target || target.visible === false || target.componentSet || target.instanceOrigin) return false
    const seen = new Set<string>([id])
    for (let cur = parents.get(id); cur && doc.nodes[cur]; cur = parents.get(cur)) {
      if (seen.has(cur)) return false
      seen.add(cur)
      const ancestor = doc.nodes[cur]
      if (ancestor.visible === false || ancestor.componentSet) return false
    }
    return true
  }
  if (explicitStart && ownerPage(explicitStart) === pageId && isPlayableStart(explicitStart)) return explicitStart
  const selectedId = selection[0]
  const selectedFrame = selectedId && ownerPage(selectedId) === pageId
    ? outerPrototypeFrame(doc, selectedId, parents)
    : undefined
  const validSelected = selectedFrame && ownerPage(selectedFrame) === pageId && isPlayableStart(selectedFrame)
    ? selectedFrame : undefined
  const flows = prototypeFlowsOnPage(doc, pageId).filter(flow => isPlayableStart(flow.startNode))
  if (validSelected && flows.some(flow => flow.startNode === validSelected)) return validSelected
  if (validSelected && (preferSelection || flows.length === 0)) return validSelected
  if (flows.length > 0) return flows[0].startNode
  return orderedPageFrames(doc, pageId, false)[0]?.id
}
