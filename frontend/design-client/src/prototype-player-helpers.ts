import type { CSSProperties } from 'react'
import { apply, boxPoints, inverse, scene, type SceneEntry } from './geometry'
import type { Bounds, DesignDocument, DesignNode, Point } from './model'
import { nestedPrototypeClip, type nestedPrototypeView } from './prototype-nested-scroll'
import type { PrototypeState } from './prototype'
import { computeStickyScreenTop, type StickySplit } from './prototype-sticky'

export function nestedPrototypeLocalClip(
  ranges: ReadonlyMap<string, { viewport?: { width: number; height: number } }>,
  doc: DesignDocument,
  table: ReadonlyMap<string, SceneEntry>,
  entry: SceneEntry,
): string | undefined {
  const node = doc.nodes[entry.id]
  if (!node) return undefined
  let polygon: Point[] | undefined
  for (const id of entry.ancestors) {
    const range = ranges.get(id) as { width?: number; height?: number; viewport?: { width: number; height: number } } | undefined
    if (!range) continue
    const frame = range.viewport ?? doc.nodes[id]
    const ancestorEntry = table.get(id)
    if (!frame || !ancestorEntry) continue
    const width = typeof range.width === 'number' ? range.width : frame.width
    const height = typeof range.height === 'number' ? range.height : frame.height
    const matrix = inverse(ancestorEntry.matrix)
    if (!polygon) {
      const m = entry.matrix
      polygon = [
        apply(m, { x: 0, y: 0 }),
        apply(m, { x: node.width, y: 0 }),
        apply(m, { x: node.width, y: node.height }),
        apply(m, { x: 0, y: node.height }),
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
  try {
    const invNode = inverse(entry.matrix)
    return 'polygon(' + polygon.map(p => {
      const local = apply(invNode, p)
      return `${local.x}px ${local.y}px`
    }).join(',') + ')'
  } catch {
    return undefined
  }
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
    const invAnc = inverse(baseAnc.matrix)
    const corners = targetCorners.map(pt => apply(invAnc, { x: pt.x - absoluteShiftX, y: pt.y - absoluteShiftY }))
    const localX = Math.min(...corners.map(pt => pt.x))
    const localY = Math.min(...corners.map(pt => pt.y))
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
  const dx = axes.x ? computeStickyScreenTop(layer.naturalX, layer.maxX, scrollPosition.left / zoom) - layer.naturalX : 0
  const dy = axes.y ? computeStickyScreenTop(layer.naturalY, layer.maxY, scrollPosition.top / zoom) - layer.naturalY : 0
  return { x: dx, y: dy }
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
  const origin = position?.origin || 'center', padding = position?.padding || 0
  const anchor = (position?.triggerId ? resolveAnchor(position.triggerId) : undefined) ??
    (position?.triggerAnchor ? {
      ...position.triggerAnchor,
      x: position.triggerAnchor.x - (position.triggerId && fixedIds.has(position.triggerId) ? 0 : scrollPosition.left / zoom),
      y: position.triggerAnchor.y - (position.triggerId && fixedIds.has(position.triggerId) ? 0 : scrollPosition.top / zoom),
    } : undefined)
  const x = origin === 'manual' ? (anchor?.x ?? 0) + (position?.x || 0)
    : origin.endsWith('left') ? padding
    : origin.endsWith('right') ? viewport.width / zoom - box.width - padding
    : (viewport.width / zoom - box.width) / 2
  const y = origin === 'manual' ? (anchor?.y ?? 0) + (position?.y || 0)
    : origin.startsWith('top') ? padding
    : origin.startsWith('bottom') ? viewport.height / zoom - box.height - padding
    : (viewport.height / zoom - box.height) / 2
  return { x, y }
}

export interface TextLinkHotspot {
  id: string
  name: string
  url: string
  bounds: Bounds
}

export function collectTextLinkHotspots(
  doc: DesignDocument,
  entries: readonly { id: string; bounds: Bounds }[],
  descendants: ReadonlySet<string>,
  fixedIds: ReadonlySet<string>,
  stickyIds: ReadonlySet<string>,
  hasInteractions: (id: string) => boolean,
  normalizeUrl: (raw: string) => string | null | undefined,
): TextLinkHotspot[] {
  const out: TextLinkHotspot[] = []
  for (const e of entries) {
    const n = doc.nodes[e.id]
    if (!n || n.kind !== 'text' || n.visible === false || !descendants.has(e.id) || fixedIds.has(e.id) || stickyIds.has(e.id)) continue
    if (hasInteractions(e.id)) continue
    const safeUrl = n.textRuns?.map(run => run.link ? normalizeUrl(run.link) : null).find((u): u is string => !!u)
    if (safeUrl) out.push({ id: e.id, name: n.name, url: safeUrl, bounds: e.bounds })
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
): string | undefined {
  if (!nestedEntries) return undefined
  return isAxisAlignedHotspotMatrix(entry.matrix)
    ? nestedPrototypeClip(nested, nestedEntries, entry, zoom)
    : nestedPrototypeLocalClip(nested.ranges, doc, nestedEntries, entry)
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

function lastValidIndex(doc: DesignDocument, list: readonly string[] | undefined, current: string): number {
  if (!list?.length) return -1
  for (let i = list.length - 1; i >= 0; i--) {
    const id = list[i]
    if (id && id !== current && doc.nodes[id]) return i
  }
  return -1
}

/** Resolve `←` / `→` (and Previous/Next Frame buttons) in Figma Present/Inline
 * against visited history first so skipping an intermediate branch and stepping
 * back returns to the actual previous visited screen instead of an unvisited
 * spatial sibling (#6726). */
export function resolvePrototypeStep(
  doc: DesignDocument,
  base: PrototypeState,
  steppableFrames: ReadonlyArray<{ id: string }>,
  currentFrameIndex: number,
  delta: -1 | 1,
  sketch: boolean,
): PrototypeStepResolution | undefined {
  if (!sketch) {
    if (delta === -1) {
      const backIdx = lastValidIndex(doc, base.history, base.current)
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
        const target = steppableFrames[currentFrameIndex - 1]
        if (target && target.id !== base.current) {
          return {
            targetId: target.id,
            history: [],
            forwardHistory: [...(base.forwardHistory ?? []), base.current].slice(-256),
            historyTransitions: undefined,
          }
        }
      }
      return undefined
    }
    const forwardIdx = lastValidIndex(doc, base.forwardHistory, base.current)
    if (forwardIdx >= 0) {
      const targetId = base.forwardHistory?.[forwardIdx]
      if (targetId) {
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
    }
  }
  if (steppableFrames.length <= 1) return undefined
  const nextIndex = currentFrameIndex < 0 ? 0 : Math.max(0, Math.min(steppableFrames.length - 1, currentFrameIndex + delta))
  const target = steppableFrames[nextIndex]
  if (!target || target.id === base.current) return undefined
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
  return !!el.closest(
    'input,select,textarea,[contenteditable="true"],[role="combobox"],[role="listbox"],[role="option"],.prototype-options-menu',
  )
}
