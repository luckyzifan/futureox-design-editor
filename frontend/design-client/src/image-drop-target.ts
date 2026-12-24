import type { Editor } from './engine'
import { allParents } from './geometry'
import { imageData } from './image-import'
import { paint, type DesignNode, type Point } from './model'

export type ImageDropTarget = { nodeId: string; mode: 'replace' | 'add-fill' }

const SHAPE_FILL_KINDS = new Set<DesignNode['kind']>(['frame', 'rectangle', 'ellipse', 'polygon', 'star', 'vector'])

export function isRasterDropFile(file: File | undefined): boolean {
  if (!file) return false
  if (/\.(png|jpe?g|webp|gif|tiff?|heic|heif|psd)$/i.test(file.name)) return true
  return /^image\/(png|jpeg|webp|gif|tiff|heic|heif|vnd\.adobe\.photoshop)$/i.test(file.type)
}

export function resolveImageDropTarget(editor: Editor, point: Point): ImageDropTarget | null {
  const id = editor.hit(point, true, undefined, editor.state.view.zoom)
  if (!id) return null
  const doc = editor.state.doc, node = doc.nodes[id]
  if (!node || node.locked || node.instance || node.instanceOrigin || !interactiveTextOrShapeTarget(doc, id)) return null
  if (node.fills.some(fill => fill.kind === 'image' && !!fill.image && !fill.video)) return { nodeId: id, mode: 'replace' }
  if (SHAPE_FILL_KINDS.has(node.kind) && !node.booleanOperation) return { nodeId: id, mode: 'add-fill' }
  return null
}

function interactiveTextOrShapeTarget(doc: Editor['state']['doc'], id: string): boolean {
  const parents = allParents(doc)
  for (let at: string | undefined = id; at && doc.nodes[at]; at = parents.get(at)) {
    const node = doc.nodes[at]
    if (node.locked || node.instanceOrigin) return false
  }
  return true
}

export function commandImageDropTarget(editor: Editor, file: File | undefined, point: Point): ImageDropTarget | null {
  if (!isRasterDropFile(file) || editor.readOnly || editor.state.busy || editor.interactionActive) return null
  return resolveImageDropTarget(editor, point)
}

export function applyImageToDropTarget(editor: Editor, target: ImageDropTarget, imageUri: string): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const res = editor.change(target.mode === 'replace' ? '替换图像' : '添加图像填充', draft => {
    const node = draft.nodes[target.nodeId]
    if (!node || node.locked) return
    if (target.mode === 'replace') {
      const index = node.fills.findIndex(fill => fill.kind === 'image' && !!fill.image && !fill.video)
      if (index >= 0) {
        const next = { ...node.fills[index], image: imageUri }
        delete next.video
        delete next.transform
        node.fills[index] = next
        return
      }
    }
    node.fills = [...node.fills, { ...paint('#ffffff', 'image'), image: imageUri, fit: 'cover', visible: true }]
  })
  return res.status === 'committed'
}

/** Apply one dropped raster image to the hit shape/frame/image at `point`.
 * Returns false when the modifier drop has no eligible target so callers can
 * fall back to the ordinary insert-as-new-layer path. */
export async function applyCommandImageDrop(
  editor: Editor,
  file: File,
  point: Point,
  current: () => boolean = () => true,
): Promise<boolean> {
  const target = commandImageDropTarget(editor, file, point)
  if (!target) return false
  const doc = editor.state.doc
  const maxPixels = doc.colorManagement ? 8_388_608 : 16_777_216
  const image = await imageData(file, maxPixels, doc.colorManagement)
  if (!current() || editor.readOnly || editor.state.busy || editor.interactionActive) return true
  if (!editor.state.doc.nodes[target.nodeId]) return true
  applyImageToDropTarget(editor, target, image.data)
  return true
}
