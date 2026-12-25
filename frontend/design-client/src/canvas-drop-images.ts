import type { Editor } from './engine'
import { canvasDropFrame } from './canvas-drop'
import { arrangeDroppedImages, type DropImagePlacement } from './drop-image-layout'
import { apply, inverse, worldMatrix } from './geometry'
import { applyCommandImageDrop, commandImageDropTarget } from './image-drop-target'
import { node, paint, type Point } from './model'
import { imageData } from './persistence'
import { GIF_FIRST_FRAME_RULE, WEBP_FIRST_FRAME_RULE, isGifImportFile } from './image-import'
import { fitImportedImageToFrame } from './sketch-import-fit'
import { sketchLayerPreference } from './sketch-layer-preference'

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
  const decoded: { file: File; image: Awaited<ReturnType<typeof imageData>> }[] = []
  for (const file of files) {
    if (!current()) return
    const image = await imageData(file, maxPixels, editor.state?.doc?.colorManagement)
    if (!current()) return
    decoded.push({ file, image })
  }
  if (!decoded.length || !current()) return
  for (const { image } of decoded) {
    if (image.resized) {
      editor.notify(`图片超过 ${Math.floor(maxPixels / 1e4)} 万像素预算，已降采样至 ${image.width}×${image.height}`)
    }
  }
  const scaleToFit = sketchLayerPreference.getSnapshot().importImageScaleToFit
  const createdIds: string[] = []
  const pageId = editor.state.page
  const inserted = editor.change('导入图片', (doc) => {
    const page = doc.pages.find(candidate => candidate.id === pageId)
    if (!page) return
    const targetContainerId = canvasDropFrame(doc, pageId, [], p, true) ?? null
    const targetContainer = targetContainerId ? doc.nodes[targetContainerId] : undefined
    const sizes = decoded.map(({ image }) =>
      scaleToFit && targetContainer?.kind === 'frame'
        ? fitImportedImageToFrame(image.width, image.height, targetContainer)
        : { width: image.width, height: image.height },
    )
    const placements: DropImagePlacement[] =
      options.grid !== false && sizes.length > 1
        ? arrangeDroppedImages(sizes, p)
        : sizes.map(size => ({ x: p.x, y: p.y, width: size.width, height: size.height }))
    const invContainer = targetContainerId ? inverse(worldMatrix(doc, targetContainerId)) : null
    for (let index = 0; index < decoded.length; index++) {
      const { file, image } = decoded[index]
      const at = placements[index]
      const imageNode = node('rectangle', at.x, at.y, at.width, at.height)
      imageNode.name = file.name
      imageNode.fills = [{ ...paint('#ffffff'), kind: 'image', image: image.data, fit: 'cover' }]
      if (targetContainer && invContainer) {
        const localOrigin = apply(invContainer, { x: at.x, y: at.y })
        imageNode.transform = [1, 0, 0, 1, localOrigin.x, localOrigin.y]
        doc.nodes[imageNode.id] = imageNode
        targetContainer.children.push(imageNode.id)
      } else {
        doc.nodes[imageNode.id] = imageNode
        page.children.push(imageNode.id)
      }
      createdIds.push(imageNode.id)
    }
  }, createdIds)
  if (inserted?.status === 'committed') {
    const firstFrameRules = [
      ...(decoded.some(({ file, image }) => image.animation === 'first-frame' && isGifImportFile(file)) ? [GIF_FIRST_FRAME_RULE] : []),
      ...(decoded.some(({ file, image }) => image.animation === 'first-frame' && !isGifImportFile(file)) ? [WEBP_FIRST_FRAME_RULE] : []),
    ]
    if (firstFrameRules.length) editor.notify(firstFrameRules.join(' '))
  }
}
