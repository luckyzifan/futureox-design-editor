import { activeSketchFrameOrder, resolveSketchAutoLinks, SKETCH_AUTO_LINK } from './sketch-auto-link'
import type { Editor } from './engine'
import { selectTopLevelCanvasIds } from './canvas-workflow-shortcuts'
import { realPages } from './fig-document'
import type { Bounds, DesignDocument, Point } from './model'
import { allParents, scene, type ParentMap, type SceneEntry } from './geometry'
import { fitBounds, type CanvasSize } from './canvas-camera'
import { interactivePath } from './selection-hierarchy'
import { prototypeCanvasInteractions, type Interaction, type PrototypeAction } from './prototype'

export type PrototypeLink = {
  id: string
  sourceId: string
  targetId: string
  from: Point
  to: Point
  c1: Point
  c2: Point
  offPage: boolean
  label?: string
}

/** Resolve the outermost frame shared by the visible selection on this page. */
export function selectedTopLevelFrameId(editor: Editor, includeSelectedFrame = true): string | undefined {
  const { doc, page } = editor.state
  const parents = editor.parentMap(doc)
  let frame: string | undefined
  for (const id of editor.topSelection(true)) {
    const path = interactivePath(doc, page, id, true, parents)
    const outer = (includeSelectedFrame ? path : path.slice(0, -1)).find(at => doc.nodes[at].kind === 'frame')
    if (!outer || (frame && frame !== outer)) return
    frame = outer
  }
  return frame
}

export function selectedTopLevelFrameBounds(editor: Editor): Bounds | undefined {
  const frame = selectedTopLevelFrameId(editor)
  return frame ? editor.entries().find(entry => entry.id === frame)?.bounds : undefined
}

/** Page owning a node. Callers that walk many nodes pass one shared parent map;
 * without one it is built for an existing node, which is a full document pass. */
export function pageOfNode(doc: DesignDocument, id: string, parents?: ParentMap): string | null {
  if (!doc.nodes[id]) return null
  const pages = new Set(doc.pages.map(page => page.id))
  const links = parents ?? allParents(doc)
  let at: string | undefined = id
  const seen = new Set<string>()
  while (at && !seen.has(at)) {
    seen.add(at)
    const parent = links.get(at)
    if (parent && pages.has(parent)) return parent
    at = parent
  }
  return null
}

function rowSort(a: Bounds, b: Bounds): number {
  // A key derived from the row centre is transitive. Comparing absolute Y
  // differences formed cycles for tall overlapping frames.
  const band = 40
  const rowA = Math.round((a.y + a.height / 2) / band)
  const rowB = Math.round((b.y + b.height / 2) / band)
  if (rowA !== rowB) return rowA - rowB
  if (a.x !== b.x) return a.x - b.x
  return a.y - b.y
}

export function orderedFrames(doc: DesignDocument, pageId: string): { id: string; bounds: Bounds }[] {
  const parents = allParents(doc)
  const pages = new Set(doc.pages.map(page => page.id))
  return scene(doc, pageId)
    .filter(entry => {
      const node = doc.nodes[entry.id]
      if (!node?.visible || node.instanceOrigin || node.kind !== 'frame') return false
      // Figma N/Shift+N walks top-level frames and frames inside Sections.
      const parent = parents.get(entry.id)
      return !!parent && (pages.has(parent) || doc.nodes[parent]?.kind === 'section')
    })
    .map(entry => ({ id: entry.id, bounds: entry.bounds }))
    .sort((a, b) => rowSort(a.bounds, b.bounds) || (a.id < b.id ? -1 : 1))
}

export function prototypeLinks(doc: DesignDocument, pageId: string, entries: readonly SceneEntry[] = scene(doc, pageId), includeInstanceOverrides = false): PrototypeLink[] {
  const onPage = new Map(entries.map(entry => [entry.id, entry]))
  const direct = doc.prototype?.interactions || {}
  let interactions: Map<string, typeof direct[string]> | undefined
  if (includeInstanceOverrides) for (const { id } of entries) {
    const node = doc.nodes[id]
    if (!node?.instance || node.instanceOrigin) continue
    const local = prototypeCanvasInteractions(doc, id, true)
    if (local && local !== direct[id]) (interactions ??= new Map(Object.entries(direct))).set(id, local)
  }
  const links: PrototypeLink[] = []
  // One topology pass for every link: pageOfNode would rebuild it per action.
  const parents = allParents(doc)
  for (const [sourceId, events] of interactions ?? Object.entries(direct)) {
    const source = onPage.get(sourceId)
    if (!source) continue
    resolveSketchAutoLinks(doc, events, sourceId).forEach((event, eventIndex) => {
      event.actions.forEach((action, actionIndex) => {
        if (!action.target || !['navigate', 'overlay', 'swap-with', 'swap-overlay', 'change-to', 'scroll-to'].includes(action.kind) || !doc.nodes[action.target]) return
        const target = onPage.get(action.target)
        const rtl = action.value===SKETCH_AUTO_LINK && activeSketchFrameOrder()==='rtl'
        const from = { x: source.bounds.x + (rtl ? 0 : source.bounds.width), y: source.bounds.y + source.bounds.height / 2 }
        const to = target
          ? { x: target.bounds.x + (rtl ? target.bounds.width : 0), y: target.bounds.y + target.bounds.height / 2 }
          : { x: from.x + 72, y: from.y }
        const bend = (rtl ? -1 : 1) * Math.max(48, Math.abs(to.x - from.x) * 0.45)
        const page = pageOfNode(doc, action.target, parents)
        links.push({
          id: `${sourceId}:${eventIndex}:${actionIndex}`,
          sourceId,
          targetId: action.target,
          from,
          to,
          c1: { x: from.x + bend, y: from.y },
          c2: { x: to.x - bend, y: to.y },
          offPage: !target,
          label: !target && page ? doc.pages.find(item => item.id === page)?.name : undefined,
        })
      })
    })
  }
  return links
}

function cubic(link: PrototypeLink, t: number): Point {
  const u = 1 - t
  const uu = u * u, tt = t * t
  return {
    x: uu * u * link.from.x + 3 * uu * t * link.c1.x + 3 * u * tt * link.c2.x + tt * t * link.to.x,
    y: uu * u * link.from.y + 3 * uu * t * link.c1.y + 3 * u * tt * link.c2.y + tt * t * link.to.y,
  }
}

export type SelectedPrototypeInteraction = {
  link: PrototypeLink
  interaction: Interaction
  action: PrototypeAction
  sourceId: string
  eventIdx: number
  actionIdx: number
}

export function parsePrototypeLinkId(id: string): { sourceId: string; eventIdx: number; actionIdx: number } | null {
  const parts = id.split(':')
  if (parts.length < 3) return null
  const actionIdx = Number(parts.pop()), eventIdx = Number(parts.pop()), sourceId = parts.join(':')
  if (!sourceId || !Number.isInteger(eventIdx) || eventIdx < 0 || !Number.isInteger(actionIdx) || actionIdx < 0) return null
  return { sourceId, eventIdx, actionIdx }
}

/** Resolve the currently opened prototype interaction popover target.
 * Link-less actions (`open-link`, `back`, `close-overlay`, or unset target)
 * stay anchored to their source node while the popover remains open (#5035). */
export function resolveSelectedPrototypeInteraction(
  doc: DesignDocument,
  entries: readonly SceneEntry[],
  links: readonly PrototypeLink[],
  selectedLinkId: string | null,
  includeInstanceOverrides: boolean,
): SelectedPrototypeInteraction | null {
  if (!selectedLinkId) return null
  const parsed = parsePrototypeLinkId(selectedLinkId)
  if (!parsed) return null
  const { sourceId, eventIdx, actionIdx } = parsed
  const interaction = prototypeCanvasInteractions(doc, sourceId, includeInstanceOverrides)?.[eventIdx]
  const action = interaction?.actions[actionIdx]
  if (!interaction || !action) return null
  const existing = links.find(item => item.id === selectedLinkId)
  if (existing) return { link: existing, interaction, action, sourceId, eventIdx, actionIdx }
  const source = entries.find(entry => entry.id === sourceId)
  if (!source) return null
  const from = { x: source.bounds.x + source.bounds.width, y: source.bounds.y + source.bounds.height / 2 }
  const to = { x: from.x + 72, y: from.y }
  return {
    link: {
      id: selectedLinkId,
      sourceId,
      targetId: action.target ?? '',
      from,
      to,
      c1: { x: from.x + 48, y: from.y },
      c2: { x: to.x - 48, y: to.y },
      offPage: false,
    },
    interaction,
    action,
    sourceId,
    eventIdx,
    actionIdx,
  }
}

export function hitPrototypeLink(links: readonly PrototypeLink[], point: Point, zoom: number): PrototypeLink | null {
  const tolerance = 8 / Math.max(zoom, 0.02)
  for (const link of links) {
    for (let step = 0; step <= 24; step++) {
      const sample = cubic(link, step / 24)
      if (Math.hypot(sample.x - point.x, sample.y - point.y) <= tolerance) return link
    }
  }
  return null
}

/** Screen-size arrow at `tip`, pointing away from `toward` (the incoming tangent). */
export function prototypeArrowPoints(tip: Point, toward: Point, zoom: number): [Point, Point, Point] {
  const dx = tip.x - toward.x
  const dy = tip.y - toward.y
  const len = Math.hypot(dx, dy) || 1
  const ux = dx / len
  const uy = dy / len
  const size = 11 / Math.max(zoom, 0.02)
  const wing = size * 0.62
  const baseX = tip.x - ux * size
  const baseY = tip.y - uy * size
  return [
    tip,
    { x: baseX - uy * wing, y: baseY + ux * wing },
    { x: baseX + uy * wing, y: baseY - ux * wing },
  ]
}

export function hitPrototypeHead(link: PrototypeLink, point: Point, zoom: number): boolean {
  return Math.hypot(link.to.x - point.x, link.to.y - point.y) <= 12 / Math.max(zoom, 0.02)
}

/** Select a node and fit it. Switches page when the target lives elsewhere. */
export function jumpToNode(editor: Editor, id: string, size: CanvasSize): boolean {
  const node = editor.state.doc.nodes[id]
  if (!node) return false
  const page = pageOfNode(editor.state.doc, id, editor.parentMap())
  if (!page) return false
  if (page !== editor.state.page && !editor.switchPage(page)) return false
  if (editor.state.doc.nodes[id] !== node && !editor.state.doc.nodes[id]) return false
  editor.select([id])
  const entry = editor.entries().find(item => item.id === id)
  if (!entry) return true
  editor.set({ view: fitBounds(entry.bounds, size) })
  return true
}

/** Fn+Left/Right follows Sketch's frame order, including graphics and frames in sections.
 * Pan to the target without changing the user's magnification. */
export function stepSketchFrame(editor: Editor, direction: 1 | -1, size: CanvasSize, inset = 0): boolean {
  const { doc, page, selection } = editor.state
  const ids = selectTopLevelCanvasIds(doc, page)
  if (!ids.length) return false
  const parents = editor.parentMap(doc)
  const frames = new Set(ids)
  let current = selection.at(-1)
  while (current && !frames.has(current)) current = parents.get(current)
  const index = current ? ids.indexOf(current) : direction === 1 ? -1 : 0
  const target = ids[(index + direction + ids.length) % ids.length]
  const bounds = editor.entries().find(entry => entry.id === target)?.bounds
  if (!bounds) return false
  const view = editor.flushPendingView()
  editor.select([target])
  editor.setViewFromCommand({ ...view,
    x: size.width / 2 - (bounds.x + bounds.width / 2) * view.zoom,
    y: (inset + size.height) / 2 - (bounds.y + bounds.height / 2) * view.zoom,
  })
  return true
}

/** Figma Mac N / Shift+N: zoom to the next or previous top-level frame. */
export function jumpFrame(editor: Editor, direction: 1 | -1, size: CanvasSize): boolean {
  const frames = orderedFrames(editor.state.doc, editor.state.page)
  if (!frames.length) return false
  const parents = allParents(editor.state.doc)
  let current: string | undefined = editor.state.selection[0]
  const seen = new Set<string>()
  while (current && !seen.has(current) && !frames.some(frame => frame.id === current)) {
    seen.add(current)
    current = parents.get(current)
  }
  const index = frames.findIndex(frame => frame.id === current)
  const next = index < 0
    ? frames[direction > 0 ? 0 : frames.length - 1]
    : frames[(index + direction + frames.length) % frames.length]
  if (!next) return false
  editor.select([next.id])
  // Keep the frame clear of the floating bottom toolbar.
  editor.set({ view: fitBounds(next.bounds, { width: size.width, height: Math.max(1, size.height - 48) }) })
  return true
}

/** Move to the adjacent visible page. Hidden Figma canvases stay in the file,
 * and `---` divider rows are list separators rather than destinations. */
export function jumpPage(editor: Editor, direction: 1 | -1): boolean {
  const pages = realPages(editor.state.doc)
  const index = pages.findIndex(page => page.id === editor.state.page)
  const page = pages[index + direction]
  return !!page && editor.switchPage(page.id)
}
