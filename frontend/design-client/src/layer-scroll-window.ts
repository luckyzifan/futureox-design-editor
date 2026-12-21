/** Virtual window and keyboard-tabbable row range for a layer-list scroll
 * offset. Kept pure so the scroll handler can reject offsets that render the
 * exact same rows without allocating or publishing a new React state. */
export type LayerScrollWindow = Readonly<{
  start: number
  end: number
  first: number
  last: number
}>

export function layerScrollWindow(
  scroll: number,
  rowHeight: number,
  height: number,
  rowCount: number,
): LayerScrollWindow {
  const start = Math.max(0, Math.floor(scroll / rowHeight) - 6)
  const end = Math.min(rowCount, start + Math.ceil(height / rowHeight) + 12)
  if (rowCount <= 0) return { start, end, first: -1, last: -1 }
  const first = Math.min(Math.max(start, Math.floor(scroll / rowHeight)), Math.max(start, end - 1))
  const last = Math.min(
    Math.max(first, Math.ceil((scroll + Math.max(rowHeight, height)) / rowHeight) - 1),
    Math.max(start, end - 1),
  )
  return { start, end, first, last }
}

export function sameLayerScrollWindow(a: LayerScrollWindow, b: LayerScrollWindow) {
  // Quantize by the rendered overscan window and its first tabbable row; the
  // fractional last-visible row changes without changing any rendered card.
  return a.start === b.start && a.end === b.end && a.first === b.first
}
