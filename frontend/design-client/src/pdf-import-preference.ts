import { blank, node, paint, validateDocument } from './model'
import { rasterizePdfFirstPagePng } from './pdf-first-page-png'
import { bytesToDataUrl } from './shared/encoding'
import type { ImportedDesign } from './import-svg'

/** Convert the first PDF page to a bounded local bitmap when the Sketch
 * "Import PDFs as vector paths" setting is off. The editable PDF import path
 * remains the default and is unchanged. */
export function rasterizedPdfDocument(bytes: Uint8Array, name: string): ImportedDesign {
  const png = rasterizePdfFirstPagePng(bytes, 2048)
  if (png.length < 24) throw new Error('PDF page rasterization returned no image')
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const width = Math.max(1, view.getUint32(16, false))
  const height = Math.max(1, view.getUint32(20, false))
  const document = blank(name || 'PDF')
  const image = node('rectangle', 0, 0, Math.min(width, 2048), Math.min(height, 2048))
  image.name = name || 'PDF'
  image.fills = [{ ...paint('#ffffff'), kind: 'image', image: bytesToDataUrl(png, 'image/png'), fit: 'cover' }]
  document.nodes[image.id] = image
  document.pages[0].children = [image.id]
  return { document: validateDocument(document), warnings: [] }
}
