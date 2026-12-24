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

function compareTargets(a: { x: number; offset: number }, b: { x: number; offset: number }): number {
  return a.x - b.x || a.offset - b.offset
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
  const focusX = xAt(focus)
  const targets = [...new Set(candidates)]
    .map(offset => ({ offset, x: xAt(offset) }))
    .sort(compareTargets)
  if (key === 'ArrowRight') {
    for (const target of targets) {
      if (target.offset !== focus && (target.x > focusX || (target.x === focusX && target.offset > focus))) {
        return target.offset
      }
    }
    return focus
  }
  for (let index = targets.length - 1; index >= 0; index--) {
    const target = targets[index]
    if (target.offset !== focus && (target.x < focusX || (target.x === focusX && target.offset < focus))) {
      return target.offset
    }
  }
  return focus
}
