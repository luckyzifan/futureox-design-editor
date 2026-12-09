import { RASTER_IMPORT_EXTENSION } from './embedded-raster'

export const DESIGN_DROP_EXTENSION = /\.(fd|json|svg|svgz|fig|sketch|pdf)$/i

export type EditorDropDecision =
  | { kind: 'ignore' }
  | { kind: 'open-design'; index: number }
  | { kind: 'import-images'; indexes: number[] }
  | { kind: 'reject'; reason: 'multiple-design' | 'images-need-canvas' }

/** Home and the open canvas share one drop decision. Unsupported names are ignored.
 * Several design files are rejected instead of opening the first one silently.
 * Images on Home need an open canvas; images on the canvas import. */
export function classifyEditorDrop(files: readonly { name: string }[], home: boolean): EditorDropDecision {
  const design: number[] = []
  const images: number[] = []
  files.forEach((file, index) => {
    if (DESIGN_DROP_EXTENSION.test(file.name)) design.push(index)
    else if (RASTER_IMPORT_EXTENSION.test(file.name)) images.push(index)
  })
  if (!design.length && !images.length) return { kind: 'ignore' }
  if (design.length > 1) return { kind: 'reject', reason: 'multiple-design' }
  if (design.length === 1) return { kind: 'open-design', index: design[0] }
  if (home) return { kind: 'reject', reason: 'images-need-canvas' }
  return { kind: 'import-images', indexes: images }
}
