import { useMemo } from 'react'
import type { CanvasCamera } from './canvas-camera'
import { parsePrototypeLinkId } from './canvas-navigation'
import { CanvasOverlayPreview } from './CanvasOverlayPreview'
import type { Editor } from './engine'
import type { SceneEntry } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument } from './model'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { prototypeCanvasInteractions, type PrototypeAction } from './prototype'
import { sketchOverlayTarget } from './sketch-overlay-target'

function manualPlacement(action: PrototypeAction | undefined, eventIdx: number, actionIdx: number) {
  if (!action?.target || (action.kind !== 'overlay' && action.kind !== 'swap-overlay')) return
  const position = action.overlayPosition
  if (position?.origin !== 'manual' || position.x === undefined || position.y === undefined) return
  return { eventIdx, actionIdx, target: action.target, offset: { x: position.x, y: position.y } }
}

// A layer may have several overlay actions, including instance overrides.
// Only infer a wire when there is exactly one manual placement to edit.
function selectedPlacement(doc: DesignDocument, source: string, selectedLinkId?: string | null) {
  const events = prototypeCanvasInteractions(doc, source, true)
  if (!events) return
  if (selectedLinkId) {
    const link = parsePrototypeLinkId(selectedLinkId)
    if (link?.sourceId !== source) return
    return manualPlacement(events[link.eventIdx]?.actions[link.actionIdx], link.eventIdx, link.actionIdx)
  }
  let found
  for (const [i, event] of events.entries()) {
    for (const [j, action] of event.actions.entries()) {
      const candidate = manualPlacement(action, i, j)
      if (!candidate) continue
      if (found) return
      found = candidate
    }
  }
  return found
}

export function FigmaCanvasOverlay({ editor, source, byId, selectedLinkId, view, locale }: {
  byId: ReadonlyMap<string, SceneEntry>
  editor: Editor; source: SceneEntry; selectedLinkId?: string | null; view: CanvasCamera; locale: string
}) {
  const { doc, page } = editor.state
  const placement = useMemo(() => {
    const active = selectedPlacement(doc, source.id, selectedLinkId)
    if (!active || !doc.nodes[active.target]) return
    const parents = editor.parentMap(doc)
    const scope = createProtectedNodeScope(doc, parents)
    if (protectedNodeReason(doc, source.id, scope) || protectedNodeReason(doc, active.target, scope) ||
        isEffectivelyLocked(doc, source.id, parents) || isEffectivelyLocked(doc, active.target, parents)) return
    const entry = byId.get(active.target)
    if (entry) return entry.hidden ? undefined : { ...active, pageId: page, bounds: entry.bounds }
    const { pageId, bounds } = sketchOverlayTarget(doc, active.target, parents)
    if (bounds) return { ...active, pageId, bounds }
  }, [doc, page, editor, source.id, byId, selectedLinkId])
  if (!placement) return null
  const { target, eventIdx, actionIdx, offset, pageId, bounds } = placement
  // Like layoutFigmaOverlayOffset, manual coordinates start at the trigger's
  // scene bounds. The target's own box only determines the transparent crop.
  return <CanvasOverlayPreview key={JSON.stringify([source.id, eventIdx, actionIdx, target])}
    mode="figma" editor={editor} source={source.id} target={target} pageId={pageId} box={bounds}
    view={view} locale={locale} offset={offset} limit={1e7}
    position={{ x: source.bounds.x + offset.x, y: source.bounds.y + offset.y }}
    editable={() => !isEffectivelyLocked(doc, source.id, editor.parentMap(doc))}
    write={(draft, next) => {
      const action = prototypeCanvasInteractions(draft, source.id, true)?.[eventIdx]?.actions[actionIdx]
      if (action?.target !== target || action.overlayPosition?.origin !== 'manual') return
      Object.assign(action.overlayPosition, next)
    }} />
}
