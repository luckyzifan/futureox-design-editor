import type { DesignDocument } from './model'
import type { PresentedFrame } from './kernel/Surface'

export type CpuGestureChromeHold = {
  session: number
  page: string
  selection: readonly string[]
}

const TRANSFORM_GESTURES = new Set(['move', 'resize', 'scale', 'rotate'])

/** A CPU reference surface keeps its presented frame until another exact
 * frame arrives; at high zoom pressure limits that frame may be retained
 * indefinitely. Selection chrome for a transform gesture (and while its live
 * document awaits presentation) must follow the live document instead of that
 * stale snapshot. GPU paths keep their own presented interaction lockstep. */
export function cpuGestureChromeHoldsLiveDocument(input: {
  presented: Pick<PresentedFrame, 'document' | 'epoch' | 'pageId' | 'preview' | 'computeBackend'> | null | undefined
  liveDocument: DesignDocument
  page: string
  session: number
  selection: readonly string[]
  ownedDrag: { kind: string; moved?: boolean; session: number; page: string } | null | undefined
  hold: CpuGestureChromeHold | null | undefined
}): boolean {
  const { presented, liveDocument, page, session, selection, ownedDrag, hold } = input
  if (presented?.computeBackend !== 'cpu') return false
  const dragging = !!ownedDrag && ownedDrag.session === session && ownedDrag.page === page &&
    TRANSFORM_GESTURES.has(ownedDrag.kind) && (ownedDrag.kind !== 'move' || ownedDrag.moved === true)
  const held = !!hold && hold.session === session && hold.page === page &&
    hold.selection.length === selection.length &&
    hold.selection.every((id, index) => id === selection[index])
  if (!dragging && !held) return false
  return !(presented.preview !== true && presented.epoch === session &&
    presented.pageId === page && presented.document === liveDocument)
}
