import { canvasDropFrame } from './canvas-drop'
import type { DesignDocument, DesignNode, Point } from './model'

/** Resolve the selected frame or the frame under the import anchor. */
export function sketchImageImportFrame(
  doc: DesignDocument,
  pageId: string,
  selection: readonly string[],
  point: Point,
): DesignNode | undefined {
  if (selection.length === 1) {
    const selected = doc.nodes[selection[0]]
    if (selected?.kind === 'frame' && !selected.instance && !selected.instanceOrigin &&
        !selected.componentSet && !selected.locked) return selected
  }
  const id = canvasDropFrame(doc, pageId, [], point, true)
  const frame = id ? doc.nodes[id] : undefined
  return frame?.kind === 'frame' && !frame.componentSet ? frame : undefined
}

/** Scale an imported image down (never up) to fit inside a frame. */
export function fitImportedImageToFrame(
  width: number,
  height: number,
  frame: Pick<DesignNode, 'width' | 'height'>,
): { width: number; height: number } {
  if (![width, height, frame.width, frame.height].every(value => Number.isFinite(value) && value > 0)) {
    return { width, height }
  }
  const scale = Math.min(1, frame.width / width, frame.height / height)
  return { width: Math.max(0.01, width * scale), height: Math.max(0.01, height * scale) }
}
