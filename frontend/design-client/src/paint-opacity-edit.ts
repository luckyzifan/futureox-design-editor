import type { DesignDocument } from './model'
import type { PaintColorTarget } from './property-preview'
import { interfacePreference } from './interface-preference'

/** Opacity stays editable while a paint color is variable-linked. */
export function canEditSolidPaintOpacity(document: DesignDocument, target: PaintColorTarget): boolean {
  const n = document.nodes[target.nodeId]
  if (!n || n.kind === 'slice') return false
  if (target.kind === 'solid-stroke') {
    const st = n.strokes[target.strokeIndex]
    return st?.id === target.strokeId && st.paint.kind === 'solid' && !n.styleRefs?.strokes &&
      !Object.keys(n.bindings ?? {}).some(path => path === `strokes.${target.strokeIndex}.paint.opacity`)
  }
  const p = n.fills[target.fillIndex]
  return p?.kind === 'solid' && p.id === target.fillId &&
    (!n.styleRefs?.fills || (interfacePreference.getSnapshot().uiMode==='sketch' && !n.instance && !n.instanceOrigin && !n.locked &&
      document.designSystem?.styles[n.styleRefs.fills]?.kind==='paint')) &&
    !Object.keys(n.bindings ?? {}).some(path => path === `fills.${target.fillIndex}.opacity`)
}
