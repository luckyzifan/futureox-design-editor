import { stickyNoteRootForText } from './board-tools'
import { kernelTextLayout } from './kernel/picking'
import type { DesignDocument } from './model'

/**
 * FigJam sticky notes auto-height with their wrapped text. The board template
 * keeps a fixed-width text child pinned 16 px inside the note, so both boxes
 * must grow together: the note frame and its text layer (plus the constraint
 * height baseline) all follow the measured line box. This intentionally only
 * grows: shortening text does not undo a manual resize or restore 240 px.
 */
export function growStickyNoteToText(doc: DesignDocument, textId: string): boolean {
  const text = doc.nodes[textId]
  const root = stickyNoteRootForText(doc, textId)
  if (!text || !root || text.textPath) return false
  const top = text.transform[5]
  const bottom = root.height - top - text.height
  if (!(top >= 0) || !(bottom >= 0)) return false
  let measured: number
  try {
    measured = Math.ceil(kernelTextLayout(text).height)
  } catch {
    // Board helpers also run without the text kernel (layout, imports, tests).
    return false
  }
  if (!Number.isFinite(measured) || measured <= text.height + 0.01) return false
  root.height = top + measured + bottom
  text.height = measured
  if (text.constraints) text.constraints.referenceHeight = root.height
  return true
}
