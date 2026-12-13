import type { Editor } from '../engine'
import { contoursToNetwork } from '../geometry'
import { node, paint, type DesignNode, type Point } from '../model'
import { findNodePageId } from './design-changes'
import { vectorizeBitmap, type VectorizeMode, type VectorizeResult } from './bitmap-vectorize'
import { expandedPixelSize, mirrorExpandPixels } from './image-expand'

const MAX_TRACE_SIDE = 768
const INSERT_GAP = 24

export type SelectedImage = { node: DesignNode; uri: string }

export function selectedImageNode(editor: Editor): SelectedImage | undefined {
  if (editor.state.selection.length !== 1) return undefined
  const selected = editor.state.doc.nodes[editor.state.selection[0]]
  if (!selected || selected.locked) return undefined
  const fills = selected.fills.filter(fill => fill.visible && fill.kind === 'image' && typeof fill.image === 'string')
  if (fills.length !== 1) return undefined
  const uri = fills[0].image || ''
  return /^data:image\/(png|jpeg|webp|gif);base64,/.test(uri) ? { node: selected, uri } : undefined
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
  const decoded = await decodeImageForTrace(image.uri)
  return vectorizeBitmap(decoded, { mode })
}

export type TraceCommit = { frameId: string; pathCount: number; groupCount: number }

/** Add editable vector paths once, as one undo entry. The source bitmap stays
 * untouched; the traced frame is placed beside it. */
export function commitTracedImage(editor: Editor, source: DesignNode, result: VectorizeResult): TraceCommit {
  const pageId = findNodePageId(editor, source.id) ?? editor.state.page
  const frame = node('frame', source.transform[4] + source.width + INSERT_GAP, source.transform[5], source.width, source.height)
  frame.name = `矢量化 · ${source.name || source.kind}`.slice(0, 200)
  frame.fills = []
  const scaleX = source.width / result.width
  const scaleY = source.height / result.height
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
    for (const child of children) draft.nodes[child.id] = child
    draft.nodes[frame.id] = frame
    page.children.push(frame.id)
  }, [frame.id])
  if (commit.status !== 'committed') throw new Error('矢量路径没有通过文档校验，原图没有改动。')
  editor.notify(`已生成 ${children.length} 组可编辑矢量路径，可单步撤销`)
  return { frameId: frame.id, pathCount: children.length, groupCount: children.length }
}

const MAX_EXPAND_SIDE = 4096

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

/** Expand a picture layer and fill the new canvas by mirroring its edges.
 * The source region is copied 1:1; no generative model is called. */
export async function commitExpandedImageContent(editor: Editor, source: DesignNode, aspect: ExpandAspect) {
  const fillIndex = source.fills.findIndex(fill => fill.visible && fill.kind === 'image' && typeof fill.image === 'string')
  if (fillIndex < 0) throw new Error('选中的图层没有可扩展的图片填充。')
  const paintId = source.fills[fillIndex].id
  const decoded = await decodeImageForExpand(source.fills[fillIndex].image!)
  const size = expandedSize(source.width, source.height, aspect)
  const nextWidth = Math.round(size.width * 100) / 100
  const nextHeight = Math.round(size.height * 100) / 100
  if (nextWidth === source.width && nextHeight === source.height) throw new Error('当前已经是这个比例，原图没有改动。')
  const pixels = expandedPixelSize(decoded, source.width, source.height, { width: nextWidth, height: nextHeight })
  const expanded = mirrorExpandPixels(decoded, pixels.width, pixels.height)
  const uri = await encodePixels(expanded)
  const commit = editor.change(`扩图（${aspect}）`, draft => {
    const target = draft.nodes[source.id]
    if (!target) throw new Error('源图层已不存在。')
    const fill = target.fills.find(item => item.id === paintId) ?? target.fills.find(item => item.visible && item.kind === 'image')
    if (!fill) throw new Error('源图层的图片填充已不存在。')
    target.width = nextWidth
    target.height = nextHeight
    fill.kind = 'image'
    fill.image = uri
    fill.fit = 'stretch'
    fill.visible = true
    delete fill.transform
    delete fill.tile
    delete fill.adjust
    delete fill.video
    delete fill.mesh
  }, [source.id])
  if (commit.status !== 'committed') throw new Error('扩图没有通过文档校验，原图没有改动。')
  editor.notify(`已按 ${aspect} 镜像延伸边缘并扩展到 ${Math.round(nextWidth)}×${Math.round(nextHeight)}，可单步撤销`)
  return { width: nextWidth, height: nextHeight, capped: pixels.capped }
}

export type ExpandAspect = '1:1' | '4:3' | '16:9' | '9:16'

export function expandedSize(width: number, height: number, aspect: ExpandAspect) {
  const [w, h] = aspect.split(':').map(Number)
  const targetRatio = w / h
  const sourceRatio = width / height
  return targetRatio >= sourceRatio
    ? { width: height * targetRatio, height }
    : { width, height: width / targetRatio }
}

export function expandAspectFor(width: number, height: number): ExpandAspect {
  const ratio = width / height
  return Math.abs(ratio - 9 / 16) < Math.abs(ratio - 1) && ratio < 0.75 ? '9:16' : '1:1'
}

/** Extend the image layer's canvas to a target aspect ratio without cropping
 * or resampling the source bitmap. The image paint is switched to `contain`,
 * so the original pixels stay visible and the added area is transparent. */
export function commitExpandedImage(editor: Editor, source: DesignNode, aspect: ExpandAspect) {
  const size = expandedSize(source.width, source.height, aspect)
  const nextWidth = Math.round(size.width * 100) / 100
  const nextHeight = Math.round(size.height * 100) / 100
  if (nextWidth === source.width && nextHeight === source.height) throw new Error('当前已经是这个比例，原图没有改动。')
  const commit = editor.change(`扩图（${aspect}）`, draft => {
    const target = draft.nodes[source.id]
    if (!target) throw new Error('源图层已不存在。')
    target.width = nextWidth
    target.height = nextHeight
    for (const fill of target.fills) if (fill.kind === 'image') fill.fit = 'contain'
  }, [source.id])
  if (commit.status !== 'committed') throw new Error('扩图没有通过文档校验，原图没有改动。')
  editor.notify(`已按 ${aspect} 扩展到 ${Math.round(nextWidth)}×${Math.round(nextHeight)}，可单步撤销`)
  return { width: nextWidth, height: nextHeight }
}