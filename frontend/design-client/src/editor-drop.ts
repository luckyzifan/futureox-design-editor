import { RASTER_IMPORT_EXTENSION } from './embedded-raster'

export const DESIGN_DROP_EXTENSION = /\.(fd|json|fig|jam|deck|sketch|pdf)$/i
export const VECTOR_DROP_EXTENSION = /\.(svg|svgz|ai)$/i

export type EditorDropDecision =
  | { kind: 'ignore' }
  | { kind: 'open-design'; index: number; skippedIndexes?: number[] }
  | { kind: 'import-layers'; indexes: number[]; skippedIndexes?: number[] }
  | { kind: 'reject'; reason: 'multiple-design' | 'images-need-canvas' | 'unsupported-format' }

/** Home and the open canvas share one drop decision. Non-empty unsupported drops
 * are rejected explicitly so the user gets feedback instead of silent no-ops.
 * Mixed drops record skipped indexes so remaining files are never dropped silently. */
export function classifyEditorDrop(files: readonly { name: string }[], home: boolean): EditorDropDecision {
  if (!files.length) return { kind: 'ignore' }
  const design: number[] = []
  const layers: number[] = []
  const vectors: number[] = []
  const unsupported: number[] = []
  files.forEach((file, index) => {
    if (DESIGN_DROP_EXTENSION.test(file.name)) design.push(index)
    else if (VECTOR_DROP_EXTENSION.test(file.name)) { layers.push(index); vectors.push(index) }
    else if (RASTER_IMPORT_EXTENSION.test(file.name)) layers.push(index)
    else unsupported.push(index)
  })
  if (!layers.length && !design.length) return { kind: 'reject', reason: 'unsupported-format' }
  if (home) {
    const opens = [...design, ...vectors].sort((a, b) => a - b)
    if (opens.length > 1) return { kind: 'reject', reason: 'multiple-design' }
    if (opens.length === 1) {
      const chosen = opens[0]
      const skipped = files.map((_, idx) => idx).filter(idx => idx !== chosen)
      return skipped.length ? { kind: 'open-design', index: chosen, skippedIndexes: skipped } : { kind: 'open-design', index: chosen }
    }
    return { kind: 'reject', reason: 'images-need-canvas' }
  }
  if (design.length > 1) return { kind: 'reject', reason: 'multiple-design' }
  if (design.length === 1) {
    const chosen = design[0]
    const skipped = files.map((_, idx) => idx).filter(idx => idx !== chosen)
    return skipped.length ? { kind: 'open-design', index: chosen, skippedIndexes: skipped } : { kind: 'open-design', index: chosen }
  }
  return unsupported.length
    ? { kind: 'import-layers', indexes: layers, skippedIndexes: unsupported }
    : { kind: 'import-layers', indexes: layers }
}