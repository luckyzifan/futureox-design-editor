import { getWordSegmenter } from './intl-text'

/** Word-like boundaries that Option/Ctrl+Arrow navigation may land on inside a
 * line. Non-word punctuation runs keep the existing skip behaviour. */
export function wordBoundaryOffsets(text: string, start: number, end: number): number[] {
  const offsets = new Set<number>([start, end])
  for (const part of getWordSegmenter().segment(text)) {
    if (!part.isWordLike) continue
    const partEnd = part.index + part.segment.length
    if (part.index >= start && part.index <= end) offsets.add(part.index)
    if (partEnd >= start && partEnd <= end) offsets.add(partEnd)
  }
  return [...offsets].sort((a, b) => a - b)
}

/** Move once along the visual left-to-right caret order of a mixed BiDi line.
 * `xAt` is the rendered caret x for a logical UTF-16 boundary, so mirrored RTL
 * runs are traversed in their visual direction while every logical boundary
 * remains reachable exactly once. At either visual edge the caret clamps. */
export function adjacentVisualOffset(
  candidates: readonly number[],
  focus: number,
  key: 'ArrowLeft' | 'ArrowRight',
  xAt: (offset: number) => number,
): number {
  // The adjacent caret is the nearest eligible (x, logical offset).
  // Scan once and keep the tie break, without building and sorting a
  // per-keystroke array. Duplicate offsets cannot change the result.
  const focusX = xAt(focus)
  const right = key === 'ArrowRight'
  let best = focus, bestX = focusX
  for (const offset of candidates) {
    if (offset === focus) continue
    const x = xAt(offset)
    const delta = x - focusX || offset - focus
    if (right ? delta <= 0 : delta >= 0) continue
    const order = x - bestX || offset - best
    if (best === focus || (right ? order < 0 : order > 0)) {
      best = offset
      bestX = x
    }
  }
  return best
}
