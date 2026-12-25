import type { Editor } from './engine'
import { arrangeDroppedImages, type DropImagePlacement } from './drop-image-layout'
import { applyCommandImageDrop, commandImageDropTarget } from './image-drop-target'
import { node, paint, type Point } from './model'
import { imageData } from './persistence'
import { GIF_FIRST_FRAME_RULE, WEBP_FIRST_FRAME_RULE, isGifImportFile } from './image-import'

export async function importDroppedImages(
  editor: Editor, files: readonly File[], p: Point, maxPixels: number, current: () => boolean,
  options: { grid?: boolean; dropOntoExisting?: boolean } = {},
) {
  if (options.dropOntoExisting && files.length === 1 && commandImageDropTarget(editor, files[0], p)) {
    try { if (await applyCommandImageDrop(editor, files[0], p, current)) return } catch (error) {
      if (current()) editor.notify(error instanceof Error ? error.message : String(error), { key: 'imageImportFailed', error: error instanceof Error ? error.message : String(error) })
      return
    }
  }
  const decoded: { file: File; image: Awaited<ReturnType<typeof imageData>>; width: number; height: number }[] = []
  for (const file of files) {
    if (!current()) return
    const image = await imageData(file, maxPixels, editor.state?.doc?.colorManagement)
    if (!current()) return
    const k = Math.min(1, 600 / image.width, 600 / image.height)
    decoded.push({ file, image, width: image.width * k, height: image.height * k })
  }
  let placements: DropImagePlacement[] = decoded.map(item => ({ x: p.x, y: p.y, width: item.width, height: item.height }))
  if (options.grid !== false && decoded.length > 1) {
    placements = arrangeDroppedImages(decoded, p)
  }
  for (let index = 0; index < decoded.length; index++) {
    if (!current()) return
    const { file, image } = decoded[index]
    const at = placements[index]
    if (image.resized)
      editor.notify(`图片超过 ${Math.floor(maxPixels / 1e4)} 万像素预算，已降采样至 ${image.width}×${image.height}`)
    const imageNode = node('rectangle', at.x, at.y, at.width, at.height)
    imageNode.name = file.name
    imageNode.fills = [{ ...paint('#ffffff'), kind: 'image', image: image.data }]
    const inserted = editor.change('导入图片', (doc) => {
      doc.nodes[imageNode.id] = imageNode
      doc.pages.find(page => page.id === editor.state.page)?.children.push(imageNode.id)
    }, [imageNode.id])
    if (inserted?.status === 'committed' && image.animation === 'first-frame') {
      editor.notify(isGifImportFile(file) ? GIF_FIRST_FRAME_RULE : WEBP_FIRST_FRAME_RULE)
    }
  }
}
