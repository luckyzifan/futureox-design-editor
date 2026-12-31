import type { Editor } from '../engine'
import { multiply, translate, tryInverse } from '../commands/affine'
import { isProtectedPage } from '../fig-document'
import { figmaDevMode } from '../figma-dev-mode'
import { contoursToNetwork, worldMatrix } from '../geometry'
import { materializedImageTransform } from '../image-crop'
import { interfacePreference } from '../interface-preference'
import { isEffectivelyLocked } from '../layer-lock'
import { node, paint, type DesignNode, type Paint, type Point } from '../model'
import { protectedNodeReason } from '../protected-node'
import { findNodePageId } from './design-changes'
import { vectorizeBitmap, type VectorizeMode, type VectorizeResult } from './bitmap-vectorize'
import { expandedPixelSize, mirrorExpandPixels, type PixelImage } from './image-expand'
import { embeddedRasterUri } from '../raster-assets'

const MAX_TRACE_SIDE = 768
const INSERT_GAP = 24

export type SelectedImage = { node: DesignNode; uri: string }

function assertImageWriteAllowed(editor: Editor, pageId: string, source?: DesignNode) {
  if (editor.readOnly) {
    throw new Error(editor.readOnlyMessage || '当前文档为只读，原图没有改动。')
  }
  if (interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode()) {
    throw new Error('开发模式只能查看，不能修改文档')
  }
  if (!editor.state.doc.pages.some(item => item.id === pageId) || isProtectedPage(editor.state.doc, pageId)) {
    throw new Error('当前页面为受保护的外部组件库或内部页，原图没有改动。')
  }
  if (source) {
    const live = editor.state.doc.nodes[source.id]
    if (source.locked || (live && isEffectivelyLocked(editor.state.doc, live.id))) {
      throw new Error('选中的图层或父级已锁定，原图没有改动。')
    }
  }
}

function assertMutableImageTarget(editor: Editor, pageId: string, source: DesignNode) {
  assertImageWriteAllowed(editor, pageId, source)
  const live = editor.state.doc.nodes[source.id]
  if (source.instanceOrigin || live?.instanceOrigin) {
    throw new Error('组件实例子图层不能直接修改，原图没有改动。')
  }
  if (live && protectedNodeReason(editor.state.doc, live.id) !== null) {
    throw new Error('当前图层属于受保护的外部组件库或内部页，原图没有改动。')
  }
}

export function selectedImageNode(editor: Editor): SelectedImage | undefined {
  if (editor.readOnly) return undefined
  if (interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode()) return undefined
  if (isProtectedPage(editor.state.doc, editor.state.page)) return undefined
  if (editor.state.selection.length !== 1) return undefined
  const selected = editor.state.doc.nodes[editor.state.selection[0]]
  if (!selected || isEffectivelyLocked(editor.state.doc, selected.id)) return undefined
  const fills = selected.fills.filter(fill => fill.visible && fill.kind === 'image' && typeof fill.image === 'string')
  if (fills.length !== 1) return undefined
  const uri = embeddedRasterUri(editor.state.doc, fills[0].image)
  return uri && /^data:image\/(png|jpeg|webp|gif);base64,/.test(uri) ? { node: selected, uri } : undefined
}

type Decoded = { width: number; height: number; data: Uint8ClampedArray }

/** Decode through the renderer's own image decoder, bounded to a traceable
 * size. This never reads files, never calls a network service and never edits
 * the source layer. */
export function decodeImageForTrace(uri: string, maxSide = MAX_TRACE_SIDE): Promise<Decoded> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      const width = image.naturalWidth
      const height = image.naturalHeight
      if (!width || !height) { reject(new Error('图片尺寸无效，无法矢量化。')); return }
      const scale = Math.min(1, maxSide / Math.max(width, height))
      const targetWidth = Math.max(1, Math.round(width * scale))
      const targetHeight = Math.max(1, Math.round(height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = targetWidth
      canvas.height = targetHeight
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) { reject(new Error('当前环境无法读取图片像素，原图没有改动。')); return }
      context.clearRect(0, 0, targetWidth, targetHeight)
      context.drawImage(image, 0, 0, targetWidth, targetHeight)
      try {
        const data = context.getImageData(0, 0, targetWidth, targetHeight).data
        resolve({ width: targetWidth, height: targetHeight, data })
      } catch {
        reject(new Error('图片像素读取失败，原图没有改动。'))
      }
    }
    image.onerror = () => reject(new Error('图片无法解码，原图没有改动。'))
    image.src = uri
  })
}

export async function traceSelectedImage(editor: Editor, image: SelectedImage, mode: VectorizeMode): Promise<VectorizeResult> {
  const uri = embeddedRasterUri(editor.state.doc, image.uri)
  if (!uri) throw new Error('缺少文档内嵌图片')
  const decoded = await decodeImageForTrace(uri)
  return vectorizeBitmap(decoded, { mode })
}

export type TraceCommit = { frameId: string; pathCount: number; groupCount: number }

/** Add editable vector paths once, as one undo entry. The source bitmap stays
 * untouched; the traced frame is placed beside it in world space so nested
 * images inside translated, rotated, or scaled containers never jump away. */
export function commitTracedImage(editor: Editor, source: DesignNode, result: VectorizeResult): TraceCommit {
  const pageId = findNodePageId(editor, source.id) ?? editor.state.page
  assertImageWriteAllowed(editor, pageId, source)
  if (
    !Number.isFinite(source.width) || !Number.isFinite(source.height) || source.width <= 0 || source.height <= 0 ||
    !Number.isFinite(result.width) || !Number.isFinite(result.height) || result.width <= 0 || result.height <= 0
  ) {
    throw new Error('矢量化尺寸无效，原图没有改动。')
  }
  const frame = node('frame', 0, 0, source.width, source.height)
  frame.name = `矢量化 · ${source.name || source.kind}`.slice(0, 200)
  frame.fills = []
  const scaleX = source.width / result.width
  const scaleY = source.height / result.height
  if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX <= 0 || scaleY <= 0) {
    throw new Error('矢量化尺寸无效，原图没有改动。')
  }
  const children: DesignNode[] = []
  for (const group of result.groups) {
    const points = group.contours.flat()
    if (!points.length) continue
    const minX = Math.min(...points.map(point => point.x))
    const minY = Math.min(...points.map(point => point.y))
    const maxX = Math.max(...points.map(point => point.x))
    const maxY = Math.max(...points.map(point => point.y))
    if (maxX - minX <= 0 || maxY - minY <= 0) continue
    const vector = node('vector', minX * scaleX, minY * scaleY, (maxX - minX) * scaleX, (maxY - minY) * scaleY)
    vector.name = `${group.color} 路径`.slice(0, 120)
    vector.fills = [{ ...(source.fills.find(fill => fill.kind === 'image') ?? paint('#ffffff')), id: crypto.randomUUID(), kind: 'solid', color: group.color, opacity: 1, visible: true, image: undefined, video: undefined, adjust: undefined, tile: undefined, mesh: undefined, transform: undefined, fit: 'cover' }]
    vector.strokes = []
    vector.network = contoursToNetwork(group.contours.map(contour =>
      contour.map((point: Point) => ({ x: (point.x - minX) * scaleX, y: (point.y - minY) * scaleY })),
    ))
    children.push(vector)
  }
  if (!children.length) throw new Error('没有可用的矢量轮廓，原图没有改动。')
  frame.children = children.map(child => child.id)
  const label = `矢量化位图（${result.mode === 'mono' ? '黑白' : result.mode === 'grayscale' ? '灰度' : '彩色'}）`
  const commit = editor.change(label, draft => {
    const page = draft.pages.find(item => item.id === pageId)
    if (!page) throw new Error('目标页面已不存在。')
    const sourceWorld = draft.nodes[source.id] ? worldMatrix(draft, source.id) : source.transform
    const worldScaleX = Math.hypot(sourceWorld[0], sourceWorld[1])
    const localGap = worldScaleX > 1e-6 ? INSERT_GAP / worldScaleX : INSERT_GAP
    frame.transform = multiply(sourceWorld, translate(source.width + localGap, 0))
    for (const child of children) draft.nodes[child.id] = child
    draft.nodes[frame.id] = frame
    page.children.push(frame.id)
  }, [frame.id])
  if (commit.status !== 'committed') throw new Error('矢量路径没有通过文档校验，原图没有改动。')
  editor.notify(`已生成 ${children.length} 组可编辑矢量路径，可单步撤销`)
  return { frameId: frame.id, pathCount: children.length, groupCount: children.length }
}

const MAX_EXPAND_SIDE = 4096

/** Extract ONLY the currently visible sub-region of an image fill (honoring
 * authored crop `transform`, `cover`, and `contain` framing) into a working
 * pixel buffer matching the kernel's `ImageCoordinates` sampling rules. */
export function extractVisibleImagePixels(
  source: PixelImage,
  fill: Pick<Paint, 'fit' | 'transform'>,
  nodeWidth: number,
  nodeHeight: number,
  maxSide = MAX_EXPAND_SIDE,
): PixelImage {
  if (
    !Number.isFinite(source.width) || !Number.isFinite(source.height) || source.width <= 0 || source.height <= 0 ||
    !Number.isFinite(nodeWidth) || !Number.isFinite(nodeHeight) || nodeWidth <= 0 || nodeHeight <= 0 ||
    !Number.isFinite(maxSide) || maxSide <= 0
  ) {
    throw new Error('图片尺寸无效，无法扩图。')
  }
  const sw = Math.max(1, Math.floor(source.width))
  const sh = Math.max(1, Math.floor(source.height))
  if (source.data.length < sw * sh * 4) throw new Error('位图数据不完整，无法扩图。')
  const uvTransform = materializedImageTransform(fill, nodeWidth, nodeHeight, { width: sw, height: sh })
  const isIdentity =
    Math.abs(uvTransform[0] - 1) <= 1e-12 &&
    Math.abs(uvTransform[1]) <= 1e-12 &&
    Math.abs(uvTransform[2]) <= 1e-12 &&
    Math.abs(uvTransform[3] - 1) <= 1e-12 &&
    Math.abs(uvTransform[4]) <= 1e-12 &&
    Math.abs(uvTransform[5]) <= 1e-12
  if (isIdentity) {
    return { width: sw, height: sh, data: new Uint8ClampedArray(source.data) }
  }
  const inv = tryInverse(uvTransform)
  if (!inv || !inv.every(Number.isFinite)) {
    throw new Error('图片裁切变换无效，无法扩图。')
  }
  const rawW = Math.hypot(inv[0] * sw, inv[1] * sh)
  const rawH = Math.hypot(inv[2] * sw, inv[3] * sh)
  if (!(rawW > 0) || !(rawH > 0) || !Number.isFinite(rawW) || !Number.isFinite(rawH)) {
    throw new Error('图片裁切变换无效，无法扩图。')
  }
  const cap = Math.min(
    1,
    maxSide / Math.max(1, rawW, rawH),
    Math.sqrt(32_000_000 / Math.max(1, rawW * rawH)),
  )
  const outWidth = Math.max(1, Math.round(rawW * cap))
  const outHeight = Math.max(1, Math.round(rawH * cap))
  const data = new Uint8ClampedArray(outWidth * outHeight * 4)
  const src = source.data
  const contain = fill.fit === 'contain'

  for (let y = 0; y < outHeight; y += 1) {
    const v = (y + 0.5) / outHeight
    for (let x = 0; x < outWidth; x += 1) {
      const u = (x + 0.5) / outWidth
      const iu = inv[0] * u + inv[2] * v + inv[4]
      const iv = inv[1] * u + inv[3] * v + inv[5]
      const sx = iu * sw - 0.5
      const sy = iv * sh - 0.5
      if (contain && (sx < -0.5 || sy < -0.5 || sx >= sw - 0.5 || sy >= sh - 0.5)) {
        continue
      }
      const cx = Math.max(0, Math.min(sw - 1, sx))
      const cy = Math.max(0, Math.min(sh - 1, sy))
      const x0 = Math.floor(cx)
      const y0 = Math.floor(cy)
      const fx = cx - x0
      const fy = cy - y0
      const dst = (y * outWidth + x) * 4
      if (fx <= 1e-6 && fy <= 1e-6) {
        const idx = (y0 * sw + x0) * 4
        data[dst] = src[idx]
        data[dst + 1] = src[idx + 1]
        data[dst + 2] = src[idx + 2]
        data[dst + 3] = src[idx + 3]
        continue
      }
      const x1 = Math.min(sw - 1, x0 + 1)
      const y1 = Math.min(sh - 1, y0 + 1)
      const i00 = (y0 * sw + x0) * 4
      const i10 = (y0 * sw + x1) * 4
      const i01 = (y1 * sw + x0) * 4
      const i11 = (y1 * sw + x1) * 4
      const w00 = (1 - fx) * (1 - fy)
      const w10 = fx * (1 - fy)
      const w01 = (1 - fx) * fy
      const w11 = fx * fy
      const a00 = src[i00 + 3], a10 = src[i10 + 3], a01 = src[i01 + 3], a11 = src[i11 + 3]
      const a = w00 * a00 + w10 * a10 + w01 * a01 + w11 * a11
      if (a <= 1e-6) continue
      if (a00 === 255 && a10 === 255 && a01 === 255 && a11 === 255) {
        data[dst] = Math.round(w00 * src[i00] + w10 * src[i10] + w01 * src[i01] + w11 * src[i11])
        data[dst + 1] = Math.round(w00 * src[i00 + 1] + w10 * src[i10 + 1] + w01 * src[i01 + 1] + w11 * src[i11 + 1])
        data[dst + 2] = Math.round(w00 * src[i00 + 2] + w10 * src[i10 + 2] + w01 * src[i01 + 2] + w11 * src[i11 + 2])
        data[dst + 3] = 255
      } else {
        const p00 = w00 * a00, p10 = w10 * a10, p01 = w01 * a01, p11 = w11 * a11
        data[dst] = Math.round((p00 * src[i00] + p10 * src[i10] + p01 * src[i01] + p11 * src[i11]) / a)
        data[dst + 1] = Math.round((p00 * src[i00 + 1] + p10 * src[i10 + 1] + p01 * src[i01 + 1] + p11 * src[i11 + 1]) / a)
        data[dst + 2] = Math.round((p00 * src[i00 + 2] + p10 * src[i10 + 2] + p01 * src[i01 + 2] + p11 * src[i11 + 2]) / a)
        data[dst + 3] = Math.round(a)
      }
    }
  }
  return { width: outWidth, height: outHeight, data }
}

/** Decode at (bounded) native resolution for a 1:1 content extension. */
export function decodeImageForExpand(uri: string, maxSide = MAX_EXPAND_SIDE): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      const width = image.naturalWidth, height = image.naturalHeight
      if (!width || !height) { reject(new Error('图片尺寸无效，无法扩图。')); return }
      const scale = Math.min(1, maxSide / Math.max(width, height))
      const targetWidth = Math.max(1, Math.round(width * scale))
      const targetHeight = Math.max(1, Math.round(height * scale))
      const canvas = document.createElement('canvas')
      canvas.width = targetWidth; canvas.height = targetHeight
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) { reject(new Error('当前环境无法读取图片像素，原图没有改动。')); return }
      context.clearRect(0, 0, targetWidth, targetHeight)
      context.drawImage(image, 0, 0, targetWidth, targetHeight)
      try {
        resolve({ width: targetWidth, height: targetHeight, data: context.getImageData(0, 0, targetWidth, targetHeight).data })
      } catch { reject(new Error('图片像素读取失败，原图没有改动。')) }
    }
    image.onerror = () => reject(new Error('图片无法解码，原图没有改动。'))
    image.src = uri
  })
}

function encodePixels(image: { width: number; height: number; data: Uint8ClampedArray }): Promise<string> {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas')
    canvas.width = image.width; canvas.height = image.height
    const context = canvas.getContext('2d')
    if (!context) { reject(new Error('当前环境无法生成扩图，原图没有改动。')); return }
    const data = context.createImageData(image.width, image.height)
    data.data.set(image.data)
    context.putImageData(data, 0, 0)
    resolve(canvas.toDataURL('image/png'))
  })
}

function detachExpandedImageBindingsAndStyle(target: DesignNode) {
  if (target.bindings && (Object.hasOwn(target.bindings, 'width') || Object.hasOwn(target.bindings, 'height'))) {
    const nextBindings = { ...target.bindings }
    delete nextBindings.width
    delete nextBindings.height
    if (Object.keys(nextBindings).length > 0) target.bindings = nextBindings
    else delete target.bindings
  }
  if (target.styleRefs && Object.hasOwn(target.styleRefs, 'fills')) {
    const nextRefs = { ...target.styleRefs }
    delete nextRefs.fills
    if (Object.keys(nextRefs).length > 0) target.styleRefs = nextRefs
    else delete target.styleRefs
    if (target.sketchLayerStyleOverridden) delete target.sketchLayerStyleOverridden
  }
}

/** Expand a picture layer and fill the new canvas by mirroring its visible
 * edges. Only the currently visible cropped/cover/contain region is extracted
 * and mirror-extended so original visible pixels stay 1:1 while preserving
 * `tile` and `adjust`; no generative model is called. */
export async function commitExpandedImageContent(editor: Editor, source: DesignNode, aspect: ExpandAspect) {
  const pageId = findNodePageId(editor, source.id) ?? editor.state.page
  assertMutableImageTarget(editor, pageId, source)
  const fillIndex = source.fills.findIndex(fill => fill.visible && fill.kind === 'image' && typeof fill.image === 'string')
  if (fillIndex < 0) throw new Error('选中的图层没有可扩展的图片填充。')
  const sourceFill = source.fills[fillIndex]
  const sourceImage = sourceFill.image
  if (typeof sourceImage !== 'string') throw new Error('选中的图层没有可扩展的图片填充。')
  const paintId = sourceFill.id
  const size = expandedSize(source.width, source.height, aspect)
  const nextWidth = Math.round(size.width * 100) / 100
  const nextHeight = Math.round(size.height * 100) / 100
  if (nextWidth === source.width && nextHeight === source.height) throw new Error('当前已经是这个比例，原图没有改动。')
  const hasActiveTile = Boolean(sourceFill.tile && sourceFill.tile.mode !== 'none')
  let uri = sourceImage
  let capped = false
  if (!hasActiveTile) {
    const sourceUri = embeddedRasterUri(editor.state.doc, sourceImage)
    if (!sourceUri) throw new Error('缺少文档内嵌图片')
    const decoded = await decodeImageForExpand(sourceUri)
    const visible = extractVisibleImagePixels(decoded, sourceFill, source.width, source.height)
    const pixels = expandedPixelSize(visible, source.width, source.height, { width: nextWidth, height: nextHeight })
    const expanded = mirrorExpandPixels(visible, pixels.width, pixels.height)
    uri = await encodePixels(expanded)
    capped = pixels.capped
  }
  assertMutableImageTarget(editor, pageId, source)
  const commit = editor.change(`扩图（${aspect}）`, draft => {
    const target = draft.nodes[source.id]
    if (!target) throw new Error('源图层已不存在。')
    if (target.instanceOrigin) throw new Error('组件实例子图层不能直接修改，原图没有改动。')
    const fill = target.fills.find(item => item.id === paintId) ?? target.fills.find(item => item.visible && item.kind === 'image')
    if (!fill) throw new Error('源图层的图片填充已不存在。')
    detachExpandedImageBindingsAndStyle(target)
    target.width = nextWidth
    target.height = nextHeight
    fill.kind = 'image'
    fill.visible = true
    delete fill.video
    delete fill.mesh
    if (!hasActiveTile) {
      fill.image = uri
      if (fill.fit !== 'stretch' || fill.transform) {
        fill.transform = [1, 0, 0, 1, 0, 0]
      }
    }
  }, [source.id])
  if (commit.status !== 'committed') throw new Error('扩图没有通过文档校验，原图没有改动。')
  editor.notify(`已按 ${aspect} 镜像延伸边缘并扩展到 ${Math.round(nextWidth)}×${Math.round(nextHeight)}，可单步撤销`)
  return { width: nextWidth, height: nextHeight, capped }
}

export type ExpandAspect = '1:1' | '4:3' | '16:9' | '9:16'

const EXPAND_ASPECT_RATIOS: Readonly<Record<ExpandAspect, number>> = Object.freeze({
  '1:1': 1,
  '4:3': 4 / 3,
  '16:9': 16 / 9,
  '9:16': 9 / 16,
})

export function expandedSize(width: number, height: number, aspect: ExpandAspect) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new RangeError('图片尺寸无效，无法计算扩图尺寸。')
  }
  if (typeof aspect !== 'string' || !Object.hasOwn(EXPAND_ASPECT_RATIOS, aspect)) {
    throw new RangeError('扩图比例无效。')
  }
  const targetRatio = EXPAND_ASPECT_RATIOS[aspect]
  const sourceRatio = width / height
  const result = targetRatio >= sourceRatio
    ? { width: height * targetRatio, height }
    : { width, height: width / targetRatio }
  if (!Number.isFinite(result.width) || !Number.isFinite(result.height) || result.width <= 0 || result.height <= 0) {
    throw new RangeError('扩图目标尺寸超出有效范围。')
  }
  return result
}

export function expandAspectFor(width: number, height: number): ExpandAspect {
  const ratio = width / height
  return Math.abs(ratio - 9 / 16) < Math.abs(ratio - 1) && ratio < 0.75 ? '9:16' : '1:1'
}

/** Extend the image layer's canvas to a target aspect ratio without cropping
 * or resampling the source bitmap. The image paint is switched to `contain`,
 * so the original pixels stay visible and the added area is transparent. */
export function commitExpandedImage(editor: Editor, source: DesignNode, aspect: ExpandAspect) {
  const pageId = findNodePageId(editor, source.id) ?? editor.state.page
  assertMutableImageTarget(editor, pageId, source)
  const sourceFill = source.fills.find(fill => fill.visible && fill.kind === 'image' && typeof fill.image === 'string')
  if (!sourceFill) throw new Error('选中的图层没有可扩展的图片填充。')
  const paintId = sourceFill.id
  const size = expandedSize(source.width, source.height, aspect)
  const nextWidth = Math.round(size.width * 100) / 100
  const nextHeight = Math.round(size.height * 100) / 100
  if (nextWidth === source.width && nextHeight === source.height) throw new Error('当前已经是这个比例，原图没有改动。')
  const commit = editor.change(`扩图（${aspect}）`, draft => {
    const target = draft.nodes[source.id]
    if (!target) throw new Error('源图层已不存在。')
    if (target.instanceOrigin) throw new Error('组件实例子图层不能直接修改，原图没有改动。')
    const fill = target.fills.find(item => item.id === paintId && item.visible && item.kind === 'image')
      ?? target.fills.find(item => item.visible && item.kind === 'image')
    if (!fill) throw new Error('源图层的图片填充已不存在。')
    detachExpandedImageBindingsAndStyle(target)
    target.width = nextWidth
    target.height = nextHeight
    fill.fit = 'contain'
    // Clear any authored crop transform; keeping it would distort the image
    // after the canvas extends beyond the original bounds.
    fill.transform = [1, 0, 0, 1, 0, 0]
  }, [source.id])
  if (commit.status !== 'committed') throw new Error('扩图没有通过文档校验，原图没有改动。')
  editor.notify(`已按 ${aspect} 扩展到 ${Math.round(nextWidth)}×${Math.round(nextHeight)}，可单步撤销`)
  return { width: nextWidth, height: nextHeight }
}