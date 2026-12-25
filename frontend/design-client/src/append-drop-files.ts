import { appendDocument } from './append-document'
import { readImportImage, StaleImageImport, type DecodeImportImage } from './append-image-files'
import { screenToWorld } from './canvas-camera'
import { canvasDropFrame } from './canvas-drop'
import { defaultColorSettings } from './color'
import { rewriteDocumentColorsForSpace } from './color-field'
import { cloneValue } from './draft'
import { VECTOR_DROP_EXTENSION } from './editor-drop'
import type { Editor } from './engine'
import { apply, inverse, worldMatrix } from './geometry'
import { ImportStage, type ImportDiagnostic } from './import-diagnostics'
import { assertImportInputBytes } from './import-input-policy'
import { GIF_FIRST_FRAME_RULE, WEBP_FIRST_FRAME_RULE, isGifImportFile } from './image-import'
import { prepareDocumentForEditing } from './kernel/picking'
import { node, paint, type DesignDocument, type Point } from './model'
import { arrangeDroppedImages } from './drop-image-layout'
import { fitImportedImageToFrame } from './sketch-import-fit'
import { sketchLayerPreference } from './sketch-layer-preference'
import { interfacePreference } from './interface-preference'
import { markSketchSvgGraphic } from './sketch-graphic'

type DropItem =
  | { kind: 'image'; name: string; uri: string; width: number; height: number }
  | { kind: 'svg'; document: DesignDocument }

/** World point of a canvas drop, using the same camera projection as the canvas.
 * Drops landing outside the canvas (e.g. on sidebars/inspectors) land at the
 * visible canvas center instead of off-screen negative coordinates (#4982). */
export function dropWorldPoint(editor: Editor, clientX: number, clientY: number): Point {
  const canvas = typeof document === 'undefined' ? null : document.querySelector<HTMLElement>('[data-testid=canvas]')
  if (!canvas) throw new Error('画布尚未显示，请显示画布后再导入')
  const rect = canvas.getBoundingClientRect()
  const inside = rect.width > 0 && rect.height > 0 &&
    clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom
  const screenX = inside ? clientX - rect.left : rect.width / 2
  const screenY = inside ? clientY - rect.top : rect.height / 2
  const point = screenToWorld(editor.flushPendingView(), { x: screenX, y: screenY })
  if (![point.x, point.y].every(Number.isFinite)) throw new Error('画布视图无效，请重试')
  return point
}

function droppedLayerName(fileName: string): string {
  const base = fileName.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').trim()
  return (base || '导入图层').slice(0, 200)
}

function alignSvgColorSpace(source: DesignDocument, target: DesignDocument): DesignDocument {
  const targetEmpty = !Object.keys(target.nodes).length
  if (targetEmpty && !target.colorManagement) return source
  const targetColor = target.colorManagement ?? defaultColorSettings()
  const sourceColor = source.colorManagement ?? defaultColorSettings()
  if (
    sourceColor.documentSpace === targetColor.documentSpace &&
    sourceColor.referenceWhiteNits === targetColor.referenceWhiteNits &&
    sourceColor.peakLuminanceNits === targetColor.peakLuminanceNits
  ) return source
  // Keep unmanaged SDR targets strict against wide-gamut P3 SVGs so out-of-gamut colors are never silently corrupted.
  if (!target.colorManagement && sourceColor.documentSpace !== 'srgb') return source
  const aligned = cloneValue(source)
  const from = sourceColor.documentSpace
  const to = targetColor.documentSpace
  if (from === 'srgb' && to === 'display-p3') {
    rewriteDocumentColorsForSpace(aligned, 'srgb', 'display-p3', 'convert')
  } else if (from === 'display-p3' && to === 'srgb' && target.colorManagement) {
    rewriteDocumentColorsForSpace(aligned, 'display-p3', 'srgb', 'convert')
  }
  aligned.colorManagement = cloneValue(target.colorManagement)
  if (aligned.colorManagement) {
    aligned.schemaVersion = Math.max(aligned.schemaVersion, 3) as DesignDocument['schemaVersion']
    if (target.rasterProfile) aligned.rasterProfile = target.rasterProfile
  }
  return aligned
}

/** Parent one newly created page child into the resolved frame (or the frame
 * hit at `point`), in frame local coordinates, so clip, auto layout and moving
 * the frame all include every file from a multi-file drop. */
function nestDroppedLayer(doc: DesignDocument, pageId: string, nodeId: string, point: Point, targetContainerId?: string | null) {
  const page = doc.pages.find(p => p.id === pageId)
  const created = doc.nodes[nodeId]
  if (!page || !created) return
  // An appended SVG group is already a page child; a created image is not.
  // A second page reference would fail document validation and reject the import.
  if (!page.children.includes(nodeId)) page.children.push(nodeId)
  const containerId = targetContainerId !== undefined
    ? targetContainerId
    : canvasDropFrame(doc, pageId, [nodeId], point, true)
  if (!containerId) return
  const container = doc.nodes[containerId]
  if (!container || container.children.includes(nodeId)) return
  // Keep the dropped layer authored upright in container-local axes; only
  // project its drop origin through the frame transform. Multiplying the
  // full inverse frame matrix here baked reverse rotation and negative scale
  // into children of rotated/flipped frames.
  const localOrigin = apply(inverse(worldMatrix(doc, containerId)), {
    x: created.transform[4],
    y: created.transform[5],
  })
  const [a, b, c, d] = created.transform
  created.transform = [a, b, c, d, localOrigin.x, localOrigin.y]
  page.children = page.children.filter(id => id !== nodeId)
  container.children.push(nodeId)
}

/** Import dropped SVG and raster files as layers of the current page in one
 * undoable transaction. The first layer lands on the drop point; every layer
 * keeps its file name and joins the frame under that point, if any. */
export async function appendDroppedFiles(
  editor: Editor,
  files: File[],
  point: Point,
  decode: DecodeImportImage = readImportImage,
  diagnose?: (file: File) => ImportDiagnostic,
  skippedCount = 0,
) {
  if (![point.x, point.y].every(Number.isFinite)) throw new Error('导入位置无效')
  const intended = { ...point }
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
  const items: DropItem[] = []
  const warningSet = new Set<string>()
  let animatedWebp = false
  for (let index = 0; index < files.length; index++) {
    activeIndex = index
    const file = files[index], diagnostic = diagnostics[index]
    if (VECTOR_DROP_EXTENSION.test(file.name)) {
      diagnostic?.stage(ImportStage.read)
      const bytes = new Uint8Array(await file.arrayBuffer())
      assertCurrent()
      diagnostic?.stage(ImportStage.decode)
      // The same shared admission readDesignFile uses for SVG: the large-SVG
      // MIME rule, the bounded artifact import, SVGZ decoding and document
      // validation stay owned by importDesignBytes, not a direct importSvg call.
      const { importDesignBytes } = await import('./import-design-bytes')
      const isAi = /\.ai$/i.test(file.name)
      if (isAi && (bytes.length < 5 || String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-'))
        throw new Error('仅支持 PDF 兼容的 Illustrator（.ai）文件')
      const imported = await importDesignBytes(
        bytes,
        isAi ? 'pdf' : /\.svgz$/i.test(file.name) ? 'svgz' : 'svg',
        droppedLayerName(file.name),
        isAi ? 'application/pdf' : file.type,
      )
      assertCurrent()
      diagnostic?.stage(ImportStage.validate)
      for (const warning of imported.warnings) warningSet.add(warning)
      items.push({ kind: 'svg', document: prepareDocumentForEditing(imported.document) })
    } else {
      const decoded = await (decode === readImportImage ? readImportImage(file, diagnostic, document.colorManagement) : decode(file))
      if (decoded.animation === 'first-frame' && !isGifImportFile(file)) animatedWebp = true
      const { uri, width, height } = decoded
      items.push({ kind: 'image', name: droppedLayerName(file.name), uri, width, height })
    }
    assertCurrent()
  }

  assertCurrent()
  const start = { x: intended.x, y: intended.y }
  const spacing = 20
  activeIndex = -1
  for (const diagnostic of diagnostics) diagnostic?.stage(ImportStage.commit)
  const createdIds: string[] = []
  const scaleToFit = sketchLayerPreference.getSnapshot().importImageScaleToFit
  const result = editor.change('导入图层', doc => {
    const currentPage = doc.pages.find(p => p.id === page)
    if (!currentPage) return
    const targetContainerId = canvasDropFrame(doc, page, [], start, true) ?? null
    const targetContainer = targetContainerId ? doc.nodes[targetContainerId] : undefined
    let cursorX = start.x, cursorY = start.y
    const gridImages = items.length > 1 && items.every(item => item.kind === 'image')
    const imageSizes = items.flatMap(item => item.kind === 'image'
      ? [scaleToFit && targetContainer?.kind === 'frame'
        ? fitImportedImageToFrame(item.width, item.height, targetContainer) : { width: item.width, height: item.height }]
      : [])
    const placements = gridImages ? arrangeDroppedImages(imageSizes, start, spacing) : []
    let imageIndex = 0
    for (const item of items) {
      if (item.kind === 'image') {
        const fitted = imageSizes[imageIndex]
        const at = placements[imageIndex] ?? { x: cursorX, y: cursorY }
        imageIndex++
        const imageNode = node('rectangle', at.x, at.y, fitted.width, fitted.height)
        imageNode.name = item.name
        imageNode.fills = [{ ...paint('#ffffff'), kind: 'image', image: item.uri, fit: 'cover' }]
        doc.nodes[imageNode.id] = imageNode
        nestDroppedLayer(doc, page, imageNode.id, start, targetContainerId)
        createdIds.push(imageNode.id)
        cursorY += fitted.height + spacing
      } else {
        const aligned = alignSvgColorSpace(item.document, doc)
        const groups = appendDocument(doc, aligned, page, { x: cursorX, y: cursorY })
        if (interfacePreference.getSnapshot().uiMode === 'sketch') markSketchSvgGraphic(doc, groups)
        let atX = cursorX
        for (const id of groups) {
          const group = doc.nodes[id]
          if (!group) continue
          nestDroppedLayer(doc, page, id, start, targetContainerId)
          createdIds.push(id)
          atX += group.width + 120
        }
        const first = groups.length ? doc.nodes[groups[0]] : undefined
        cursorY += (first?.height ?? 0) + spacing
      }
    }
  }, createdIds)
  const gif = files.some(isGifImportFile)
  const skippedSuffix = skippedCount > 0 ? `；已跳过 ${skippedCount} 个不支持的文件` : ''
  const firstFrameRules = [
    ...(gif ? [GIF_FIRST_FRAME_RULE] : []),
    ...(animatedWebp ? [WEBP_FIRST_FRAME_RULE] : []),
  ]
  if (result?.status === 'committed') {
    const base = `已导入 ${items.length} 个图层${skippedSuffix}`
    editor.notify(firstFrameRules.length ? `${base}。${firstFrameRules.join(' ')}` : base)
  }
  const status = result?.status ?? 'unchanged'
  for (const diagnostic of diagnostics) diagnostic?.result(status === 'committed' ? 1 : status === 'rejected' ? 3 : 2, status === 'committed' ? 1 : 0)
  const warnings = [...warningSet]
  return warnings.length ? { count: items.length, status, warnings } : { count: items.length, status }
  } catch (error) {
    for (let index = 0; index < diagnostics.length; index++) {
      const sibling = activeIndex >= 0 && index !== activeIndex
      diagnostics[index]?.fail(sibling ? new DOMException('', 'AbortError') : error, sibling)
    }
    throw error
  }
}