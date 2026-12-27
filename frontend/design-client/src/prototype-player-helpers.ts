import type { CSSProperties } from 'react'
import { allParents, apply, bounds, boxPoints, multiply, scene, type SceneEntry } from './geometry'
import { tryInverse } from './commands/affine'
import type { Bounds, DesignDocument, DesignNode, Matrix, Point } from './model'
import { nestedPrototypeClip, prototypeClipBox, type nestedPrototypeView } from './prototype-nested-scroll'
import type { Interaction, PrototypeState } from './prototype'
import { computeStickyScreenTop, type StickySplit } from './prototype-sticky'
import { kernelLayoutReady, kernelTextLayout } from './kernel/picking'
import { indexTextGeometry } from './text-edit-geometry'

export function nestedPrototypeLocalClip(
  ranges: ReadonlyMap<string, { viewport?: { width: number; height: number } }>,
  doc: DesignDocument,
  table: ReadonlyMap<string, SceneEntry>,
  entry: SceneEntry,
  localSize?: { width: number; height: number },
): string | undefined {
  const node = doc.nodes[entry.id]
  if (!node) return undefined
  const nodeWidth = localSize ? localSize.width : node.width
  const nodeHeight = localSize ? localSize.height : node.height
  let polygon: Point[] | undefined
  for (const id of entry.ancestors) {
    const clip = prototypeClipBox(doc, id, ranges.get(id))
    if (!clip) continue
    const { width, height } = clip
    const ancestorEntry = table.get(id)
    const matrix = ancestorEntry && tryInverse(ancestorEntry.matrix)
    if (!matrix) return 'inset(100%)'
    if (!polygon) {
      const m = entry.matrix
      polygon = [
        apply(m, { x: 0, y: 0 }),
        apply(m, { x: nodeWidth, y: 0 }),
        apply(m, { x: nodeWidth, y: nodeHeight }),
        apply(m, { x: 0, y: nodeHeight }),
      ]
    }
    for (const distance of [
      (p: Point) => p.x, (p: Point) => width - p.x,
      (p: Point) => p.y, (p: Point) => height - p.y,
    ]) {
      const kept: Point[] = []
      for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i], b = polygon[(i + 1) % polygon.length]
        const da = distance(apply(matrix, a)), db = distance(apply(matrix, b))
        if (da >= 0) kept.push(a)
        if ((da >= 0) !== (db >= 0)) {
          const t = da / (da - db)
          kept.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
        }
      }
      polygon = kept
      if (!polygon.length) return 'inset(100%)'
    }
  }
  if (!polygon) return undefined
  const invNode = tryInverse(entry.matrix)
  if (!invNode) return undefined
  return 'polygon(' + polygon.map(p => {
    const local = apply(invNode, p)
    return `${local.x}px ${local.y}px`
  }).join(',') + ')'
}

export function isAxisAlignedHotspotMatrix(m: readonly number[]): boolean {
  return Math.abs(m[0] - 1) < 1e-6 && Math.abs(m[1]) < 1e-6 && Math.abs(m[2]) < 1e-6 && Math.abs(m[3] - 1) < 1e-6
}

export function prototypeHotspotStyle(
  node: DesignNode,
  entry: SceneEntry,
  frame: Bounds,
  zoom: number,
  options?: { dx?: number; dy?: number; pointerEvents?: CSSProperties['pointerEvents']; clipPath?: string },
): CSSProperties {
  const m = entry.matrix
  const dx = options?.dx ?? 0
  const dy = options?.dy ?? 0
  if (isAxisAlignedHotspotMatrix(m)) {
    return {
      position: 'absolute',
      left: (entry.bounds.x - frame.x + dx) * zoom,
      top: (entry.bounds.y - frame.y + dy) * zoom,
      width: Math.max(1, entry.bounds.width * zoom),
      height: Math.max(1, entry.bounds.height * zoom),
      zIndex: 2,
      ...(options?.pointerEvents ? { pointerEvents: options.pointerEvents } : {}),
      ...(options?.clipPath ? { clipPath: options.clipPath } : {}),
    }
  }
  return {
    position: 'absolute',
    left: 0,
    top: 0,
    width: Math.max(1, node.width),
    height: Math.max(1, node.height),
    transformOrigin: '0 0',
    transform: `matrix(${m[0] * zoom},${m[1] * zoom},${m[2] * zoom},${m[3] * zoom},${(m[4] - frame.x + dx) * zoom},${(m[5] - frame.y + dy) * zoom})`,
    zIndex: 2,
    ...(options?.pointerEvents ? { pointerEvents: options.pointerEvents } : {}),
    ...(options?.clipPath ? { clipPath: options.clipPath } : {}),
  }
}

export type NestedScrollMove = { from: Point; to: Point }

export function planNestedScrollTo(
  sampledDoc: DesignDocument,
  pageId: string,
  ranges: ReadonlyMap<string, { offset: Point; max: Point }>,
  scrollTarget: string,
  scrollOffset?: { x: number; y: number },
): { moves: Map<string, NestedScrollMove>; shiftX: number; shiftY: number } {
  const moves = new Map<string, NestedScrollMove>()
  let shiftX = 0
  let shiftY = 0
  if (ranges.size === 0) return { moves, shiftX, shiftY }
  const baseEntries = scene(sampledDoc, pageId)
  const baseMap = new Map(baseEntries.map(item => [item.id, item]))
  const baseTarget = baseMap.get(scrollTarget)
  if (!baseTarget) return { moves, shiftX, shiftY }
  // Plan the innermost viewport first. The outer viewport must reveal the
  // already-scrolled target, not the original document coordinate.
  let absoluteShiftX = 0, absoluteShiftY = 0
  const targetCorners = boxPoints(baseTarget.bounds)
  for (let i = baseTarget.ancestors.length - 1; i >= 0; i--) {
    const ancId = baseTarget.ancestors[i]
    const range = ranges.get(ancId)
    const ancNode = sampledDoc.nodes[ancId]
    const baseAnc = baseMap.get(ancId)
    if (!range || !ancNode || !baseAnc) continue
    const invAnc = tryInverse(baseAnc.matrix)
    if (!invAnc) continue
    const corners = targetCorners.map(pt => apply(invAnc, { x: pt.x - absoluteShiftX, y: pt.y - absoluteShiftY }))
    const localX = Math.min(...corners.map(pt => pt.x))
    const localY = Math.min(...corners.map(pt => pt.y))
    if (!Number.isFinite(localX) || !Number.isFinite(localY)) continue
    const mode = ancNode.prototypeOverflow
    const toX = mode !== 'vertical' ? Math.max(0, Math.min(range.max.x, localX + (scrollOffset?.x ?? 0))) : range.offset.x
    const toY = mode !== 'horizontal' ? Math.max(0, Math.min(range.max.y, localY + (scrollOffset?.y ?? 0))) : range.offset.y
    absoluteShiftX += baseAnc.matrix[0] * toX + baseAnc.matrix[2] * toY
    absoluteShiftY += baseAnc.matrix[1] * toX + baseAnc.matrix[3] * toY
    const dx = toX - range.offset.x
    const dy = toY - range.offset.y
    if (dx || dy) {
      moves.set(ancId, { from: range.offset, to: { x: toX, y: toY } })
      // Scrolling an inner container forward shifts its descendants backward in world space.
      shiftX += baseAnc.matrix[0] * dx + baseAnc.matrix[2] * dy
      shiftY += baseAnc.matrix[1] * dx + baseAnc.matrix[3] * dy
    }
  }
  return { moves, shiftX, shiftY }
}

export function stickyAnchorOffset(
  stickySplit: StickySplit | null,
  nodeId: string,
  scrollPosition: { left: number; top: number },
  zoom: number,
  axes: { x: boolean; y: boolean },
): Point | undefined {
  if (!stickySplit) return undefined
  const layer = stickySplit.layers.find(item => item.descendantIds.has(nodeId))
  if (!layer) return undefined
  if (!Number.isFinite(zoom) || zoom <= 0) return { x: 0, y: 0 }
  const scrollLeft = Number.isFinite(scrollPosition.left) ? scrollPosition.left : 0
  const scrollTop = Number.isFinite(scrollPosition.top) ? scrollPosition.top : 0
  const dx = axes.x ? computeStickyScreenTop(layer.naturalX, layer.maxX, scrollLeft / zoom) - layer.naturalX : 0
  const dy = axes.y ? computeStickyScreenTop(layer.naturalY, layer.maxY, scrollTop / zoom) - layer.naturalY : 0
  return { x: Number.isFinite(dx) ? dx : 0, y: Number.isFinite(dy) ? dy : 0 }
}

export function layoutFigmaOverlayOffset(
  position: { origin?: string; padding?: number; x?: number; y?: number; triggerId?: string; triggerAnchor?: Bounds } | undefined,
  box: Bounds,
  viewport: { width: number; height: number },
  scrollPosition: { left: number; top: number },
  zoom: number,
  fixedIds: ReadonlySet<string>,
  resolveAnchor: (id: string) => Bounds | undefined,
): Point {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const origin = position?.origin || 'center'
  const padding = typeof position?.padding === 'number' && Number.isFinite(position.padding) ? position.padding : 0
  const scrollLeft = Number.isFinite(scrollPosition.left) ? scrollPosition.left : 0
  const scrollTop = Number.isFinite(scrollPosition.top) ? scrollPosition.top : 0
  const anchor = (position?.triggerId ? resolveAnchor(position.triggerId) : undefined) ??
    (position?.triggerAnchor ? {
      ...position.triggerAnchor,
      x: position.triggerAnchor.x - (position.triggerId && fixedIds.has(position.triggerId) ? 0 : scrollLeft / safeZoom),
      y: position.triggerAnchor.y - (position.triggerId && fixedIds.has(position.triggerId) ? 0 : scrollTop / safeZoom),
    } : undefined)
  const x = origin === 'manual' ? (anchor?.x ?? 0) + (position?.x || 0)
    : origin.endsWith('left') ? padding
    : origin.endsWith('right') ? viewport.width / safeZoom - box.width - padding
    : (viewport.width / safeZoom - box.width) / 2
  const y = origin === 'manual' ? (anchor?.y ?? 0) + (position?.y || 0)
    : origin.startsWith('top') ? padding
    : origin.startsWith('bottom') ? viewport.height / safeZoom - box.height - padding
    : (viewport.height / safeZoom - box.height) / 2
  return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 }
}

export interface TextLinkHotspot {
  id: string
  key?: string
  name: string
  url: string
  bounds: Bounds
  localBounds?: Bounds
}

type TextLinkSpan = { start: number; end: number; url: string }

function mergedTextLinkSpans(
  n: DesignNode,
  normalizeUrl: (raw: string) => string | null | undefined,
): TextLinkSpan[] {
  const textLen = n.text.length
  const spans: TextLinkSpan[] = []
  for (const run of n.textRuns ?? []) {
    if (!run.link) continue
    const safeUrl = normalizeUrl(run.link)
    if (!safeUrl) continue
    if (!Number.isFinite(run.start) || !Number.isFinite(run.end)) continue
    const start = Math.max(0, Math.min(textLen, Math.floor(run.start)))
    const end = Math.max(start, Math.min(textLen, Math.floor(run.end)))
    if (textLen > 0 && end <= start) continue
    spans.push({ start, end, url: safeUrl })
  }
  if (!spans.length) return spans
  spans.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: TextLinkSpan[] = []
  for (const span of spans) {
    const prev = merged.at(-1)
    if (prev && prev.url === span.url && span.start <= prev.end) {
      prev.end = Math.max(prev.end, span.end)
    } else {
      merged.push({ ...span })
    }
  }
  return merged
}

function localLinkBoxesFromLayout(
  node: DesignNode,
  span: TextLinkSpan,
  layout: ReturnType<typeof kernelTextLayout>,
  geometry: ReturnType<typeof indexTextGeometry>,
): Bounds[] {
  if (node.textPath) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    const lineHeight = node.fontSize || 12
    for (const g of layout.glyphs) {
      if (g.cluster >= span.end || g.clusterEnd <= span.start) continue
      const adv = Math.abs(g.advance)
      const rect = { x: Math.min(0, g.advance), y: -lineHeight, width: adv, height: lineHeight }
      const pts = g.pathTransform
        ? boxPoints(rect).map(pt => apply(g.pathTransform as Matrix, pt))
        : boxPoints({ x: Math.min(g.x, g.x + g.advance), y: g.y - lineHeight, width: adv, height: lineHeight })
      for (const pt of pts) {
        if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue
        if (pt.x < minX) minX = pt.x
        if (pt.y < minY) minY = pt.y
        if (pt.x > maxX) maxX = pt.x
        if (pt.y > maxY) maxY = pt.y
      }
    }
    return Number.isFinite(minX) && maxX > minX && maxY > minY
      ? [{ x: minX, y: minY, width: maxX - minX, height: maxY - minY }]
      : []
  }
  const boxes: Bounds[] = []
  for (const line of layout.lines) {
    if (line.end <= span.start || line.start >= span.end) continue
    const rowGlyphs = geometry.glyphs(line)
    let curLeft = Infinity, curRight = -Infinity
    const flush = () => {
      if (Number.isFinite(curLeft) && Number.isFinite(curRight) && curRight > curLeft && line.height > 0) {
        boxes.push({ x: curLeft, y: line.y, width: curRight - curLeft, height: line.height })
      }
      curLeft = Infinity
      curRight = -Infinity
    }
    for (const g of rowGlyphs) {
      const matches = g.cluster < span.end && g.clusterEnd > span.start
      if (!matches) {
        flush()
        continue
      }
      const left = Math.min(g.x, g.x + g.advance)
      const right = Math.max(g.x, g.x + g.advance)
      if (!Number.isFinite(left) || !Number.isFinite(right)) continue
      if (left < curLeft) curLeft = left
      if (right > curRight) curRight = right
    }
    flush()
  }
  return boxes
}

function fallbackSpanLocalBox(node: DesignNode, span: TextLinkSpan, totalSpans: number): Bounds {
  const width = Math.max(0, node.width)
  const height = Math.max(0, node.height)
  const textLen = node.text.length
  if (totalSpans <= 1 || textLen <= 0 || width <= 0) {
    return { x: 0, y: 0, width, height }
  }
  const x = (span.start / textLen) * width
  const spanWidth = Math.max(1, ((span.end - span.start) / textLen) * width)
  return { x, y: 0, width: Math.min(width - x, spanWidth), height }
}

function mapLocalBoxToWorld(
  node: DesignNode,
  entry: { bounds: Bounds; matrix?: Matrix },
  localBox: Bounds,
): Bounds {
  if (entry.matrix && entry.matrix.every(Number.isFinite)) {
    return bounds(boxPoints(localBox).map(pt => apply(entry.matrix as Matrix, pt)))
  }
  const sx = node.width > 0 ? entry.bounds.width / node.width : 1
  const sy = node.height > 0 ? entry.bounds.height / node.height : 1
  return {
    x: entry.bounds.x + localBox.x * sx,
    y: entry.bounds.y + localBox.y * sy,
    width: localBox.width * sx,
    height: localBox.height * sy,
  }
}

export function prototypeTextLinkTarget(
  node: DesignNode,
  entry: SceneEntry,
  link: TextLinkHotspot,
): { node: DesignNode; entry: SceneEntry; localSize?: { width: number; height: number } } {
  const lb = link.localBounds
  if (!lb) return { node, entry }
  const subMatrix = multiply(entry.matrix, [1, 0, 0, 1, lb.x, lb.y])
  const subEntry: SceneEntry = { ...entry, matrix: subMatrix, bounds: link.bounds }
  const subNode: DesignNode = { ...node, width: lb.width, height: lb.height }
  return { node: subNode, entry: subEntry, localSize: { width: lb.width, height: lb.height } }
}

export function interceptsTextLink(interactions: readonly Interaction[]) {
  return interactions.some(({ trigger }) => trigger === 'click' || trigger === 'touch-down' ||
    trigger === 'touch-up' || trigger === 'mouse-down' || trigger === 'mouse-up')
}

export function collectTextLinkHotspots(
  doc: DesignDocument,
  entries: readonly { id: string; bounds: Bounds; matrix?: Matrix }[],
  descendants: ReadonlySet<string>,
  fixedIds: ReadonlySet<string>,
  stickyIds: ReadonlySet<string>,
  interceptsClick: (id: string) => boolean,
  normalizeUrl: (raw: string) => string | null | undefined,
): TextLinkHotspot[] {
  const out: TextLinkHotspot[] = []
  for (const e of entries) {
    const n = doc.nodes[e.id]
    if (!n || n.kind !== 'text' || n.visible === false || !descendants.has(e.id) || fixedIds.has(e.id) || stickyIds.has(e.id)) continue
    if (interceptsClick(e.id)) continue
    const spans = mergedTextLinkSpans(n, normalizeUrl)
    if (!spans.length) continue
    let layout: ReturnType<typeof kernelTextLayout> | undefined
    let geometry: ReturnType<typeof indexTextGeometry> | undefined
    if (n.text.length > 0 && kernelLayoutReady()) {
      try {
        layout = kernelTextLayout(n)
        if (layout?.glyphs?.length) geometry = indexTextGeometry(layout, !!n.textPath)
      } catch (error) {
        void error
        layout = undefined
        geometry = undefined
      }
    }
    let rectIndex = 0
    for (const span of spans) {
      const localBoxes = layout && geometry
        ? localLinkBoxesFromLayout(n, span, layout, geometry)
        : []
      const resolvedBoxes = localBoxes.length ? localBoxes : [fallbackSpanLocalBox(n, span, spans.length)]
      for (const box of resolvedBoxes) {
        // A glyph line may be taller than a fixed text box. Clip in local
        // coordinates first, so rotation never moves a hit area outside it.
        let localBox = box
        if (!n.textPath && n.height > 0 && localBoxes.length) {
          const top = Math.max(0, box.y)
          const bottom = Math.min(n.height, box.y + box.height)
          if (bottom <= top) continue
          if (top !== box.y || bottom !== box.y + box.height)
            localBox = { ...box, y: top, height: bottom - top }
        }
        const fullBox =
          spans.length === 1 &&
          localBoxes.length === 0 &&
          localBox.x === 0 &&
          localBox.y === 0 &&
          localBox.width === Math.max(0, n.width) &&
          localBox.height === Math.max(0, n.height)
        const worldBox = fullBox ? e.bounds : mapLocalBoxToWorld(n, e, localBox)
        out.push({
          id: e.id,
          key: `${e.id}:${rectIndex++}`,
          name: n.name,
          url: span.url,
          bounds: worldBox,
          ...(fullBox ? {} : { localBounds: localBox }),
        })
      }
    }
  }
  return out
}

export function sampleAnimationClipTimeMs(
  clip: { delayMs: number; durationMs: number; repeat: 'once' | 'loop' | 'alternate' },
  timeMs: number,
): number {
  const t = Math.max(0, Number.isFinite(timeMs) ? timeMs : 0)
  if (t < clip.delayMs || clip.durationMs <= 0) return Math.min(t, clip.delayMs + Math.max(0, clip.durationMs))
  const elapsed = t - clip.delayMs
  const phase =
    clip.repeat === 'once'
      ? Math.min(elapsed, clip.durationMs)
      : clip.repeat === 'alternate' && Math.floor(elapsed / clip.durationMs) % 2
        ? clip.durationMs - (elapsed % clip.durationMs)
        : elapsed % clip.durationMs
  return clip.delayMs + phase
}

export function nestedHotspotClip(
  nested: ReturnType<typeof nestedPrototypeView>,
  nestedEntries: ReadonlyMap<string, SceneEntry> | undefined,
  doc: DesignDocument,
  entry: SceneEntry,
  zoom: number,
  localSize?: { width: number; height: number },
): string | undefined {
  if (!nestedEntries) return undefined
  return isAxisAlignedHotspotMatrix(entry.matrix)
    ? nestedPrototypeClip(nested, nestedEntries, entry, zoom)
    : nestedPrototypeLocalClip(nested.ranges, doc, nestedEntries, entry, localSize)
}

function eventsWatchGamepad(events: unknown): boolean {
  if (!Array.isArray(events)) return false
  return events.some(event => !!event && typeof event === 'object' &&
    (event as { trigger?: unknown; key?: unknown }).trigger === 'key' &&
    typeof (event as { key?: unknown }).key === 'string' &&
    (event as { key: string }).key.startsWith('Gamepad:'))
}

/** Check direct, master component, and instance-override key triggers for Gamepad bindings. */
export function hasGamepadKeyInteraction(doc: DesignDocument): boolean {
  if (Object.values(doc.prototype?.interactions ?? {}).some(eventsWatchGamepad)) return true
  for (const node of Object.values(doc.nodes)) {
    const overrides = node.instance?.overrides
    if (!overrides) continue
    for (const fields of Object.values(overrides)) {
      if (fields && typeof fields === 'object' && eventsWatchGamepad((fields as { prototypeInteractions?: unknown }).prototypeInteractions)) {
        return true
      }
    }
  }
  return false
}

/** Collect visible node IDs eligible for keyboard/gamepad triggers. A Sketch
 * Allow-All overlay (`interaction === 2`) does not block overlays or the base
 * screen underneath it. */
export function collectActiveKeyScope(
  doc: DesignDocument,
  visibleOverlays: ReadonlyArray<{ id: string; interaction?: number }>,
  descendants: ReadonlySet<string>,
): Set<string> {
  const activeScope = new Set<string>()
  const walk = (id: string) => {
    if (activeScope.has(id)) return
    const node = doc.nodes[id]
    if (!node || node.visible === false) return
    activeScope.add(id)
    node.children.forEach(walk)
  }
  let blockedBelow = false
  for (let i = visibleOverlays.length - 1; i >= 0; i--) {
    const overlay = visibleOverlays[i]
    if (doc.nodes[overlay.id]) walk(overlay.id)
    if (overlay.interaction !== 2) {
      blockedBelow = true
      break
    }
  }
  if (!blockedBelow) {
    for (const id of descendants) activeScope.add(id)
  }
  return activeScope
}

export type PrototypeStepResolution = {
  targetId: string
  history: string[]
  forwardHistory?: string[]
  historyTransitions?: PrototypeState['historyTransitions']
}

function isVisiblePrototypeFrame(
  doc: DesignDocument,
  id: string,
  parents: ReadonlyMap<string, string>,
): boolean {
  const node = doc.nodes[id]
  if (!node || node.visible === false || node.componentSet) return false
  const seen = new Set<string>([id])
  for (let cur = parents.get(id); cur && doc.nodes[cur]; cur = parents.get(cur)) {
    if (seen.has(cur)) return false
    seen.add(cur)
    const ancestor = doc.nodes[cur]
    if (ancestor.visible === false || ancestor.componentSet) return false
  }
  return true
}

function lastValidIndex(
  doc: DesignDocument,
  list: readonly string[] | undefined,
  current: string,
  parents: ReadonlyMap<string, string>,
): number {
  if (!list?.length) return -1
  for (let i = list.length - 1; i >= 0; i--) {
    const id = list[i]
    if (id && id !== current && isVisiblePrototypeFrame(doc, id, parents)) return i
  }
  return -1
}

/** Resolve `←` / `→` (and Previous/Next Frame buttons) in Figma Present/Inline
 * against visited history first so skipping an intermediate branch and stepping
 * back returns to the actual previous visited screen instead of an unvisited
 * spatial sibling (#6726). */
export function resolvePrototypeForwardHistory(
  doc: DesignDocument,
  base: PrototypeState,
): PrototypeStepResolution | undefined {
  const parents = allParents(doc)
  const forwardIdx = lastValidIndex(doc, base.forwardHistory, base.current, parents)
  if (forwardIdx < 0) return undefined
  const targetId = base.forwardHistory?.[forwardIdx]
  if (!targetId) return undefined
  const nextHistory = [...base.history, base.current].slice(-256)
  return {
    targetId,
    history: nextHistory,
    forwardHistory: base.forwardHistory?.slice(0, forwardIdx),
    historyTransitions: base.historyTransitions
      ? [...base.historyTransitions, { duration: 0 }].slice(-nextHistory.length)
      : undefined,
  }
}

export function resolvePrototypeStep(
  doc: DesignDocument,
  base: PrototypeState,
  steppableFrames: ReadonlyArray<{ id: string }>,
  currentFrameIndex: number,
  delta: -1 | 1,
  _sketch: boolean,
): PrototypeStepResolution | undefined {
  const parents = allParents(doc)
  if (delta === -1) {
    const backIdx = lastValidIndex(doc, base.history, base.current, parents)
    if (backIdx >= 0) {
      const targetId = base.history[backIdx]
      return {
        targetId,
        history: base.history.slice(0, backIdx),
        forwardHistory: [...(base.forwardHistory ?? []), base.current].slice(-256),
        historyTransitions: base.historyTransitions ? base.historyTransitions.slice(0, backIdx) : undefined,
      }
    }
    if (steppableFrames.length > 1 && currentFrameIndex > 0) {
      for (let i = currentFrameIndex - 1; i >= 0; i--) {
        const target = steppableFrames[i]
        if (target && target.id !== base.current && isVisiblePrototypeFrame(doc, target.id, parents)) {
          return {
            targetId: target.id,
            history: [],
            forwardHistory: [...(base.forwardHistory ?? []), base.current].slice(-256),
            historyTransitions: undefined,
          }
        }
      }
    }
    return undefined
  }
  const forward = resolvePrototypeForwardHistory(doc, base)
  if (forward) return forward
  if (steppableFrames.length <= 1) return undefined
  const startIndex = currentFrameIndex < 0 ? 0 : currentFrameIndex + 1
  for (let i = startIndex; i < steppableFrames.length; i++) {
    const target = steppableFrames[i]
    if (!target || target.id === base.current || !isVisiblePrototypeFrame(doc, target.id, parents)) continue
    const nextHistory = [...base.history, base.current].slice(-256)
    return {
      targetId: target.id,
      history: nextHistory,
      forwardHistory: undefined,
      historyTransitions: base.historyTransitions
        ? [...base.historyTransitions, { duration: 0 }].slice(-nextHistory.length)
        : undefined,
    }
  }
  return undefined
}

export function canStepPrototype(
  doc: DesignDocument,
  state: PrototypeState,
  steppableFrames: ReadonlyArray<{ id: string }>,
  currentFrameIndex: number,
  delta: -1 | 1,
  sketch: boolean,
): boolean {
  return !!resolvePrototypeStep(doc, state, steppableFrames, currentFrameIndex, delta, sketch)
}

/** True when keyboard focus sits inside a form control, custom select listbox/combobox,
 * or the player options popover, where global player shortcuts and authored key triggers
 * must not steal keys like R, Z, F, Space, or ArrowLeft/ArrowRight. */
export function isPrototypeShortcutBlockedTarget(target: EventTarget | null): boolean {
  const el = target as Element | null
  if (!el?.closest) return false
  const editable = el.closest('[contenteditable]')?.getAttribute('contenteditable')?.toLowerCase()
  if (editable === '' || editable === 'true' || editable === 'plaintext-only') return true
  return !!el.closest(
    'input,select,textarea,[role="textbox"],[role="spinbutton"],[role="combobox"],[role="listbox"],[role="option"],.prototype-options-menu',
  )
}
