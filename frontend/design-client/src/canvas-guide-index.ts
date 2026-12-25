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

// The Sketch canvas only draws its default page layout after it is revealed.
// Use the same visibility decision for snapping (including undefined settings).
export function canvasLayoutGuidesVisible(editor: Editor, mode: 'figma' | 'sketch') {
  return mode === 'sketch' ? sketchLayoutShown(editor) : editor.state.showAuthoredLayout !== false
}

/** Build one owned kernel smart-guide index for a gesture's target set,
 * including visible layout-grid boundaries and optional ruler guides. */
export function createCanvasGuideIndex(
  editor: Editor,
  entries: readonly SceneEntry[],
  d: Drag,
  uiMode: 'figma' | 'sketch',
) {
  const spacing = d.kind === 'move' || d.kind === 'resize' || d.kind === 'scale'
  const peerOnly = uiMode === 'sketch'
  const layoutGuides = canvasLayoutGuidesVisible(editor, uiMode)
  const targetEntries = d.sourceEntries || entries
  const targetDocument = d.sourceDocument || editor.state.doc
  const { parent, siblings, spacingTargets, excluded } = smartGuideTargets(
    targetEntries, d.ids, d.originalIds, spacing, peerOnly,
  )
  // Resize dimension matching only compares real peer bounds, never the
  // zero-width/height guide targets appended below.
  const dimensionTargets = peerOnly ? [...siblings] : undefined
  if (layoutGuides) {
    const frameIds = targetEntries
      .filter(entry => targetDocument.nodes[entry.id]?.kind === 'frame' && !excluded.has(entry.id))
      .map(entry => entry.id)
    const pageId = editor.state.page
    if (uiMode === 'sketch' && pageId && !excluded.has(pageId)) frameIds.push(pageId)
    siblings.push(...layoutGridSnapTargets(targetDocument, frameIds, excluded))
  }
  const rulersVisible = !!editor.state.rulers &&
    (uiMode !== 'sketch' || interfacePreference.getSnapshot().sketchGuides !== false)
  if (rulersVisible) {
    for (const guide of worldGuides(targetDocument, editor.state.page, targetEntries)) {
      if (excluded.has(guide.owner)) continue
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
  return {
    rulers: rulersVisible,
    ids: d.ids,
    spacing,
    peerOnly,
    layoutGuides,
    dimensionTargets,
    index: createSmartGuidesIndex(parent, siblings, spacingTargets),
  }
}
