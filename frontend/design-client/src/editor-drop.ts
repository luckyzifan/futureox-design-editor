import { RASTER_IMPORT_EXTENSION } from './embedded-raster'

export const DESIGN_DROP_EXTENSION = /\.(fd|json|fig|jam|deck|sketch|pdf)$/i
export const VECTOR_DROP_EXTENSION = /\.(svg|svgz|ai)$/i

export type EditorDropDecision =
  | { kind: 'ignore' }
  | { kind: 'open-designs'; indexes: number[]; layerIndexes?: number[]; skippedIndexes?: number[] }
  | { kind: 'import-layers'; indexes: number[]; skippedIndexes?: number[] }
  | { kind: 'reject'; reason: 'images-need-canvas' | 'unsupported-format' }

/** Home and the open canvas share one drop decision. Design/vector files open
 * as independent workspace documents; canvas drops also import raster/SVG
 * layers into the active document. Mixed drops keep every actionable group and
 * record skipped indexes so remaining files are never dropped silently. */
export function classifyEditorDrop(files: readonly { name: string }[], home: boolean): EditorDropDecision {
  if (!files.length) return { kind: 'ignore' }
  const design: number[] = []
  const vectors: number[] = []
  const rasters: number[] = []
  const unsupported: number[] = []
  files.forEach((file, index) => {
    if (DESIGN_DROP_EXTENSION.test(file.name)) design.push(index)
    else if (VECTOR_DROP_EXTENSION.test(file.name)) vectors.push(index)
    else if (RASTER_IMPORT_EXTENSION.test(file.name)) rasters.push(index)
    else unsupported.push(index)
  })
  const sorted = (indexes: number[]) => indexes.sort((a, b) => a - b)
  if (home) {
    const opens = sorted([...design, ...vectors])
    const skipped = sorted([...rasters, ...unsupported])
    if (opens.length) {
      return skipped.length
        ? { kind: 'open-designs', indexes: opens, skippedIndexes: skipped }
        : { kind: 'open-designs', indexes: opens }
    }
    if (rasters.length) return { kind: 'reject', reason: 'images-need-canvas' }
    return { kind: 'reject', reason: 'unsupported-format' }
  }
  const layers = sorted([...vectors, ...rasters])
  const skipped = sorted(unsupported)
  if (design.length) {
    return {
      kind: 'open-designs',
      indexes: sorted(design),
      ...(layers.length ? { layerIndexes: layers } : {}),
      ...(skipped.length ? { skippedIndexes: skipped } : {}),
    }
  }
  if (layers.length) {
    return skipped.length
      ? { kind: 'import-layers', indexes: layers, skippedIndexes: skipped }
      : { kind: 'import-layers', indexes: layers }
  }
  return { kind: 'reject', reason: 'unsupported-format' }
}
