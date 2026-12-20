import type { Editor } from './engine'
import { node, paint, type Point } from './model'
import { imageData } from './persistence'
import { GIF_FIRST_FRAME_RULE, WEBP_FIRST_FRAME_RULE, isGifImportFile } from './image-import'

export async function importDroppedImages(
  editor: Editor, files: readonly File[], p: Point, maxPixels: number, current: () => boolean,
) {
  for (const file of files) {
    if (!current()) return
    const image = await imageData(file, maxPixels, editor.state?.doc?.colorManagement)
    if (!current()) return
    if (image.resized)
      editor.notify(`图片超过 ${Math.floor(maxPixels / 1e4)} 万像素预算，已降采样至 ${image.width}×${image.height}`)
    const k = Math.min(1, 600 / image.width, 600 / image.height)
    const width = image.width * k, height = image.height * k
    const imageNode = node('rectangle', p.x, p.y, width, height)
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
