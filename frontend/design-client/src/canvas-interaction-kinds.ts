export const LATEST_ONLY_DRAGS: ReadonlySet<string> = new Set(['move','pan','resize','scale','parameter','handle','bend','width','crop','marquee','zoom'])
export const TRANSFORM_DRAGS: ReadonlySet<string> = new Set(['move', 'rotate', 'scale', 'resize'])
export const CAPTURED_TRANSFORMS: ReadonlySet<string> = new Set(['move', 'resize', 'scale', 'rotate', 'pivot', 'parameter'])
export const NON_POSE_DRAGS: ReadonlySet<string> = new Set(['move', 'rotate', 'scale', 'pan', 'zoom', 'pivot'])
export const ROTATE_RESIZE_SCALE: ReadonlySet<string> = new Set(['rotate', 'resize', 'scale'])
export const SELECTION_TOOLS: ReadonlySet<string> = new Set(['select', 'multiselect', 'scale'])
export const HOVER_TOOLS: ReadonlySet<string> = new Set(['select', 'multiselect', 'scale', 'vector', 'width', 'comments', 'annotate'])
export const SMART_HANDLE_KINDS: ReadonlySet<string> = new Set(['rectangle', 'ellipse', 'polygon', 'star', 'vector', 'frame'])
export const SELECTION_CHROME_EXCLUDED: ReadonlySet<string> = new Set(['vector', 'width', 'pencil', 'brush', 'marker', 'washi-tape'])
export const CANVAS_POINTER_EXCLUDED: ReadonlySet<string> = new Set(['pencil', 'brush', 'marker', 'washi-tape', 'hand'])

/** Only an owned, active mouse pan can bypass move batching. The editor
 * still coalesces camera commits. Other tools retain their sampling rules. */
export function dispatchCapturedPan(
  active: {kind: string; pointerId: number; page: string; session: number; rightClickPan?: boolean; sourceTap?: boolean},
  event: {pointerType: string; pointerId: number; buttons: number},
  editor: {state: {page: string}; sessionGeneration: number},
  platform?: string,
) {
  return platform === 'darwin' && active.kind === 'pan' && !active.rightClickPan && !active.sourceTap &&
    event.pointerType === 'mouse' && active.pointerId === event.pointerId && event.buttons === 1 &&
    active.session === editor.sessionGeneration && active.page === editor.state.page
}
