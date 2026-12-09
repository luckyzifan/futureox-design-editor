import { RASTER_IMPORT_EXTENSION } from './embedded-raster'

export const DESIGN_DROP_EXTENSION = /\.(fd|json|fig|sketch|pdf)$/i
export const VECTOR_DROP_EXTENSION = /\.(svg|svgz)$/i

export type EditorDropDecision =
  | { kind: 'ignore' }
  | { kind: 'open-design'; index: number }
  | { kind: 'import-layers'; indexes: number[] }
  | { kind: 'reject'; reason: 'multiple-design' | 'images-need-canvas' }

/** Home and the open canvas share one drop decision. Unsupported names are ignored.
 * Home still opens one SVG as a design. An open canvas imports every SVG and raster
 * as layers of the current document; several design files stay rejected. */
export function classifyEditorDrop(files: readonly { name: string }[], home: boolean): EditorDropDecision {
  const design: number[] = []
  const layers: number[] = []
  const vectors: number[] = []
  files.forEach((file, index) => {
    if (DESIGN_DROP_EXTENSION.test(file.name)) design.push(index)
    else if (VECTOR_DROP_EXTENSION.test(file.name)) { layers.push(index); vectors.push(index) }
    else if (RASTER_IMPORT_EXTENSION.test(file.name)) layers.push(index)
  })
  if (!layers.length && !design.length) return { kind: 'ignore' }
  if (home) {
    const opens = [...design, ...vectors].sort((a, b) => a - b)
    if (opens.length > 1) return { kind: 'reject', reason: 'multiple-design' }
    if (opens.length === 1) return { kind: 'open-design', index: opens[0] }
    return { kind: 'reject', reason: 'images-need-canvas' }
  }
  if (design.length > 1) return { kind: 'reject', reason: 'multiple-design' }
  if (design.length === 1) return { kind: 'open-design', index: design[0] }
  return { kind: 'import-layers', indexes: layers }
}