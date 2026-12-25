import type { Drag } from './canvas-types'
import type { Editor } from './engine'
import type { SceneEntry } from './geometry'
import { interfacePreference } from './interface-preference'
import { worldGuides } from './ruler-guides'
import { sketchLayoutShown } from './sketch-canvas-grids'
import {
  createSmartGuidesIndex,
  layoutGridSnapTargets,
  smartGuideTargets,
} from './canvas-smart-guides'

export type CanvasGuideIndexKey = {
  rulers: boolean
  ids: readonly string[]
  spacing: boolean
  peerOnly: boolean
  layoutGuides: boolean
}

export type CanvasGuideIndexCache = CanvasGuideIndexKey & {
  drag: Drag
  dimensionTargets?: ReturnType<typeof createCanvasGuideIndex>['dimensionTargets']
  index: ReturnType<typeof createSmartGuidesIndex>
}

// The Sketch canvas only draws its default page layout after it is revealed.
// Use the same visibility decision for snapping (including undefined settings).
export function canvasLayoutGuidesVisible(editor: Editor, mode: 'figma' | 'sketch') {
  return mode === 'sketch' ? sketchLayoutShown(editor) : editor.state.showAuthoredLayout !== false
}

/** Single source of truth for smart-guide index cache validation and construction. */
export function canvasGuideIndexKey(
  editor: Editor,
  d: Drag,
  uiMode: 'figma' | 'sketch',
): CanvasGuideIndexKey {
  return {
    rulers: !!editor.state.rulers &&
      (uiMode !== 'sketch' || interfacePreference.getSnapshot().sketchGuides !== false),
    ids: d.ids,
    spacing: d.kind === 'move' || d.kind === 'resize' || d.kind === 'scale',
    peerOnly: uiMode === 'sketch',
    layoutGuides: canvasLayoutGuidesVisible(editor, uiMode),
  }
}

export function canvasGuideIndexMatches(
  cached: ({ drag: Drag } & CanvasGuideIndexKey) | null | undefined,
  d: Drag,
  key: CanvasGuideIndexKey,
): boolean {
  return !!cached &&
    cached.drag === d &&
    cached.rulers === key.rulers &&
    cached.ids === key.ids &&
    cached.spacing === key.spacing &&
    cached.peerOnly === key.peerOnly &&
    cached.layoutGuides === key.layoutGuides
}

/** Build one owned kernel smart-guide index for a gesture's target set,
 * including visible layout-grid boundaries and optional ruler guides. */
export function createCanvasGuideIndex(
  editor: Editor,
  entries: readonly SceneEntry[],
  d: Drag,
  uiMode: 'figma' | 'sketch',
) {
  const key = canvasGuideIndexKey(editor, d, uiMode)
  const { spacing, peerOnly, layoutGuides, rulers: rulersVisible } = key
  const targetEntries = d.sourceEntries || entries
  const targetDocument = d.sourceDocument || editor.state.doc
  const { parent, siblings, spacingTargets, excluded } = smartGuideTargets(
    targetEntries, d.ids, d.originalIds, spacing, peerOnly, targetDocument,
  )
  // Resize dimension matching only compares real peer bounds, never the
  // zero-width/height guide targets appended below.
  const dimensionTargets = peerOnly ? [...siblings] : undefined
  const infiniteX: number[] = []
  const infiniteY: number[] = []
  if (layoutGuides) {
    const frameIds = targetEntries
      .filter(entry => targetDocument.nodes[entry.id]?.kind === 'frame' && !excluded.has(entry.id))
      .map(entry => entry.id)
    siblings.push(...layoutGridSnapTargets(targetDocument, frameIds, excluded))
    const pageId = editor.state.page
    if (uiMode === 'sketch' && pageId && !excluded.has(pageId)) {
      for (const line of layoutGridSnapTargets(targetDocument, [pageId], excluded)) {
        if (line.width === 0) infiniteX.push(line.x)
        else if (line.height === 0) infiniteY.push(line.y)
      }
    }
  }
  if (rulersVisible) {
    for (const guide of worldGuides(targetDocument, editor.state.page, targetEntries)) {
      if (excluded.has(guide.owner)) continue
      if (guide.page) {
        if (guide.guide.axis === 'x') infiniteX.push(guide.guide.position)
        else infiniteY.push(guide.guide.position)
        continue
      }
      if (Math.abs(guide.to.x - guide.from.x) < 1e-9) {
        siblings.push({
          x: guide.from.x,
          y: Math.min(guide.from.y, guide.to.y),
          width: 0,
          height: Math.abs(guide.to.y - guide.from.y),
        })
      }
      if (Math.abs(guide.to.y - guide.from.y) < 1e-9) {
        siblings.push({
          x: Math.min(guide.from.x, guide.to.x),
          y: guide.from.y,
          width: Math.abs(guide.to.x - guide.from.x),
          height: 0,
        })
      }
    }
  }
  const infiniteGuides = infiniteX.length || infiniteY.length ? { x: infiniteX, y: infiniteY } : undefined
  return {
    ...key,
    dimensionTargets,
    index: createSmartGuidesIndex(parent, siblings, spacingTargets, infiniteGuides),
  }
}
