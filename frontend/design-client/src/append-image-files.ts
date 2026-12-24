import { ImportStage, type ImportDiagnostic } from './import-diagnostics'
import { assertImportInputBytes } from './import-input-policy'
import { GIF_FIRST_FRAME_RULE, WEBP_FIRST_FRAME_RULE, imageData, isGifImportFile } from './image-import'
import type { Editor } from './engine'
import { node, paint, type Point } from './model'
import { readLocalVideoFill } from './local-video-fill'
import { fitImportedImageToFrame, sketchImageImportFrame } from './sketch-import-fit'
import { sketchLayerPreference } from './sketch-layer-preference'
import { screenToWorld, type CanvasSize } from './canvas-camera'
export type DecodedImportImage = { uri: string; width: number; height: number; animation?: 'first-frame' }
export class StaleImageImport extends Error { constructor() { super('图片导入期间画布已变化，请重新导入'); this.name = 'StaleImageImport' } }
export type DecodeImportImage = (file: File) => Promise<DecodedImportImage>
export async function readImportImage(
  file: File,
  diagnostic?: ImportDiagnostic,
  colorManagement?: Editor['state']['doc']['colorManagement'],
): Promise<DecodedImportImage> {
  diagnostic?.stage(ImportStage.read)
  const image = await imageData(file, undefined, colorManagement)
  diagnostic?.stage(ImportStage.decode)
  return {
    uri: image.data, width: image.width, height: image.height,
    ...(image.animation === 'first-frame' ? { animation: image.animation } : {}),
  }
}

/** Capture the actual visible canvas center before decoding. No fabricated viewport. */
export function captureImageImportAnchor(editor: Editor, size: CanvasSize): Point {
  if (![size.width, size.height].every(value => Number.isFinite(value) && value > 0))
    throw new Error('画布尚未显示，请显示画布后再导入图片')
  const view = editor.flushPendingView()
  const anchor = screenToWorld(view, { x: size.width / 2, y: size.height / 2 })
  if (![anchor.x, anchor.y].every(Number.isFinite)) throw new Error('画布视图无效，请重试')
  return anchor
}

export async function appendImageFiles(editor: Editor, files: File[], anchor: Point, decode: DecodeImportImage = readImportImage, diagnose?: (file: File) => ImportDiagnostic) {
  if (![anchor.x, anchor.y].every(Number.isFinite)) throw new Error('图片导入位置无效')
  const intendedAnchor = { ...anchor }
  // Ownership fix: never rebase a deferred image onto another session/page/edit.
  const session = editor.sessionGeneration, document = editor.state.doc, page = editor.state.page, version = editor.state.version
  const assertCurrent = () => {
    if (editor.sessionGeneration !== session || editor.state.doc !== document || editor.state.page !== page ||
      editor.state.version !== version || editor.interactionActive || editor.state.busy) throw new StaleImageImport()
  }
  const diagnostics = files.map(file => diagnose?.(file))
  for (const diagnostic of diagnostics) diagnostic?.bindCancellation(() => {
    try { assertCurrent(); return false } catch { return true }
  })
  let activeIndex = -1
  try {
  assertCurrent()
  for (let index = 0; index < files.length; index++) {
    activeIndex = index
    const diagnostic = diagnostics[index]
    if (diagnostic) diagnostic.run(ImportStage.admission, () => assertImportInputBytes(files[index].size))
    else assertImportInputBytes(files[index].size)
  }
  const images: { uri: string; width: number; height: number; animation?: 'first-frame' }[] = []
  for (let index = 0; index < files.length; index++) {
    activeIndex = index
    const file = files[index], diagnostic = diagnostics[index]
    diagnostic?.stage(ImportStage.decode)
    const decoded = await (decode === readImportImage ? readImportImage(file, diagnostic, document.colorManagement) : decode(file))
    assertCurrent()
    const { uri, width, height } = decoded
    images.push({ uri, width, height, ...(decoded.animation === 'first-frame' ? { animation: decoded.animation } : {}) })
  }

  assertCurrent()
  // Preserve the invocation-time intended center even if the user later pans.
  const centerX = intendedAnchor.x
  const centerY = intendedAnchor.y
  const selection = [...editor.state.selection]
  const scaleToFit = sketchLayerPreference.getSnapshot().importImageScaleToFit
  const spacing = 20
  const totalHeight = images.reduce((sum, image) => sum + image.height, 0) + Math.max(0, images.length - 1) * spacing
  let offsetY = centerY - totalHeight / 2

  activeIndex = -1
  for (const diagnostic of diagnostics) diagnostic?.stage(ImportStage.commit)
  const result = editor.change('导入图片', (doc) => {
    const targetFrame = scaleToFit ? sketchImageImportFrame(doc, page, selection, { x: centerX, y: centerY }) : undefined
    for (const { uri, width, height } of images) {
      const fitted = targetFrame ? fitImportedImageToFrame(width, height, targetFrame) : { width, height }
      // Construction fix: use all canonical required node/paint defaults.
      const imageNode = node('rectangle',
        targetFrame ? (targetFrame.width - fitted.width) / 2 : centerX - fitted.width / 2,
        targetFrame ? (targetFrame.height - fitted.height) / 2 : offsetY,
        fitted.width, fitted.height)
      imageNode.name = '图片'
      imageNode.fills = [{ ...paint('#ffffff'), kind: 'image', image: uri, fit: 'cover' }]
      doc.nodes[imageNode.id] = imageNode
      const currentPage = doc.pages.find(p => p.id === page)
      if (targetFrame) targetFrame.children.push(imageNode.id)
      else if (currentPage) currentPage.children.push(imageNode.id)
      offsetY += fitted.height + spacing
    }
  })
  const gif = files.some(isGifImportFile)
  const animatedWebp = images.some((image, index) =>
    image.animation === 'first-frame' && !isGifImportFile(files[index]))
  const firstFrameRules = [
    ...(gif ? [GIF_FIRST_FRAME_RULE] : []),
    ...(animatedWebp ? [WEBP_FIRST_FRAME_RULE] : []),
  ]
  if (result?.status === 'committed') {
    editor.notify(firstFrameRules.length
      ? `已导入 ${images.length} 张图片。${firstFrameRules.join(' ')}`
      : `已导入 ${images.length} 张图片`)
  }
  const status = result?.status ?? 'unchanged'
  for (const diagnostic of diagnostics) diagnostic?.result(status === 'committed' ? 1 : status === 'rejected' ? 3 : 2, status === 'committed' ? 1 : 0)
  return { count: images.length, status }
  } catch (error) {
    for (let index = 0; index < diagnostics.length; index++) {
      const sibling = activeIndex >= 0 && index !== activeIndex
      diagnostics[index]?.fail(sibling ? new DOMException('', 'AbortError') : error, sibling)
    }
    throw error
  }
}

/** Place one local video as a rectangle whose fill keeps the original bytes and a poster frame. */
export async function appendVideoFile(editor: Editor, file: File, offset: { x: number; y: number } = { x: 0, y: 0 }) {
  if (editor.interactionActive || editor.state.busy) throw new Error('请结束当前操作后导入图片')
  const view = globalThis.document
  const canvas = view ? view.querySelector<HTMLElement>('[data-testid=canvas]') : null
  const anchor = captureImageImportAnchor(editor, { width: canvas?.clientWidth ?? 0, height: canvas?.clientHeight ?? 0 })
  anchor.x += offset.x
  anchor.y += offset.y
  const session = editor.sessionGeneration, source = editor.state.doc, page = editor.state.page, version = editor.state.version
  const controller = new AbortController()
  const media = await readLocalVideoFill(file, source.colorManagement ? 8_388_608 : 16_777_216, controller.signal)
  if (editor.sessionGeneration !== session || editor.state.doc !== source || editor.state.page !== page ||
      editor.state.version !== version || editor.interactionActive || editor.state.busy) throw new StaleImageImport()
  const result = editor.change('置入视频', doc => {
    if (doc.schemaVersion < 34) doc.schemaVersion = 34
    const placed = node('rectangle', anchor.x - media.width / 2, anchor.y - media.height / 2, media.width, media.height)
    placed.name = '视频'
    placed.fills = [{ ...paint('#ffffff'), kind: 'image', image: media.image, video: media.video, fit: 'cover' }]
    doc.nodes[placed.id] = placed
    doc.pages.find(item => item.id === page)?.children.push(placed.id)
  })
  if (result?.status === 'committed') editor.notify('已置入视频')
  return result
}

/** Place a batch of local videos in the tab/page captured before decoding.
 * A tab/page switch invalidates the whole batch; later files never land in the
 * newly active tab. */
export async function appendVideoFiles(editor: Editor, files: File[], onError?: (error: unknown) => void) {
  const session = editor.sessionGeneration, documentId = editor.state.doc.id, page = editor.state.page
  const current = () => editor.sessionGeneration === session && editor.state.doc.id === documentId && editor.state.page === page
  let index = 0
  for (const file of files) {
    if (!current()) { onError?.(new StaleImageImport()); break }
    try {
      await appendVideoFile(editor, file, { x: index * 24, y: index * 24 })
      index++
    } catch (error) {
      onError?.(error)
      if (error instanceof StaleImageImport) break
    }
    if (!current()) { onError?.(new StaleImageImport()); break }
  }
}
