import type { Editor } from '../engine'
import { captureImageImportAnchor } from '../append-image-files'
import { isProtectedPage } from '../fig-document'
import { figmaDevMode } from '../figma-dev-mode'
import { interfacePreference } from '../interface-preference'
import { isEffectivelyLocked } from '../layer-lock'
import { node, paint, type DesignNode, type Point } from '../model'
import { hasPendingEdits } from '../pending-edits'
import type { DesignAiLayer, DesignAiResult, DesignAiVariant } from './types'

const MAX_IMPORT_VARIANTS = 4
const VARIANT_GAP = 48

export function designAiAnchor(editor: Editor): Point {
  const canvas = typeof document !== 'undefined'
    ? document.querySelector('[data-testid="canvas"]')?.getBoundingClientRect()
    : undefined
  if (canvas && Number.isFinite(canvas.width) && Number.isFinite(canvas.height) && canvas.width > 0 && canvas.height > 0) {
    return captureImageImportAnchor(editor, { width: canvas.width, height: canvas.height })
  }
  // Headless MCP or unmounted canvas fallback: deterministic origin anchor so
  // AI image placement does not depend on DOM layout metrics.
  const page = editor.state.doc.pages.find(item => item.id === editor.state.page)
  if (!page || !page.children.length) return { x: 0, y: 0 }
  let maxRight = 0
  let sumY = 0
  let count = 0
  for (const id of page.children) {
    const child = editor.state.doc.nodes[id]
    if (!child) continue
    const x = child.transform[4]
    const y = child.transform[5]
    if (Number.isFinite(x) && Number.isFinite(child.width)) {
      maxRight = Math.max(maxRight, x + child.width)
    }
    if (Number.isFinite(y) && Number.isFinite(child.height)) {
      sumY += y + child.height / 2
      count += 1
    }
  }
  return { x: maxRight + VARIANT_GAP, y: count > 0 ? sumY / count : 0 }
}

export function designAiWriteBlockReason(editor: Editor): string | undefined {
  if (editor.readOnly) return editor.readOnlyMessage || '当前文档为只读，无法执行图像写入操作。'
  if (interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode()) {
    return '开发模式只能查看，不能修改文档'
  }
  const pageId = editor.state.page
  if (!editor.state.doc.pages.some(item => item.id === pageId) || isProtectedPage(editor.state.doc, pageId)) {
    return '当前页面为受保护的外部组件库或内部页，无法写入图层。'
  }
  return undefined
}

/** Network replies may finish after editing, navigation, undo or document open. */
export function captureDesignAiOwner(editor: Editor) {
  const doc = editor.state.doc, page = editor.state.page, revision = editor.state.version, session = editor.sessionGeneration
  return () => {
    const blocked = designAiWriteBlockReason(editor)
    if (blocked) throw new Error(blocked)
    if (editor.state.doc !== doc || editor.state.page !== page || editor.state.version !== revision || editor.sessionGeneration !== session)
      throw new Error('生成期间画布已变化。结果已保留，可点击“添加到当前画布”。')
    if (editor.state.busy || editor.interactionActive || hasPendingEdits(editor))
      throw new Error('请先完成画布上的输入或操作，再添加生成结果。')
  }
}

export function selectedDesignAiImage(editor: Editor): string | undefined {
  if (designAiWriteBlockReason(editor)) return
  if (editor.state.selection.length !== 1) return
  const selected = editor.state.doc.nodes[editor.state.selection[0]]
  if (!selected || isEffectivelyLocked(editor.state.doc, selected.id)) return
  const images = selected.fills.filter(fill => fill.visible && fill.kind === 'image')
  return images.length === 1 && /^data:image\/(png|jpeg);base64,/.test(images[0].image || '') ? images[0].image : undefined
}

const PNG_PREFIX = 'data:image/png;base64,'
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]

/** Pure PNG IHDR dimension parser for headless/MCP/test environments without DOM Image decoding. */
export async function pngImageDimensions(uri: string): Promise<{ width: number; height: number }> {
  if (typeof uri !== 'string' || !uri.startsWith(PNG_PREFIX)) {
    throw new Error('生成图片无法解码，画布未改动。')
  }
  const encoded = uri.slice(PNG_PREFIX.length)
  let raw: string
  try {
    // Only the first 33 bytes (44 base64 chars) are required to inspect signature + IHDR.
    raw = atob(encoded.slice(0, 48))
  } catch {
    throw new Error('生成图片无法解码，画布未改动。')
  }
  if (raw.length < 24) throw new Error('生成图片无法解码，画布未改动。')
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (raw.charCodeAt(i) !== PNG_SIGNATURE[i]) throw new Error('生成图片无法解码，画布未改动。')
  }
  if (raw.slice(12, 16) !== 'IHDR') throw new Error('生成图片无法解码，画布未改动。')
  const readU32 = (offset: number) =>
    (((raw.charCodeAt(offset) << 24) |
      (raw.charCodeAt(offset + 1) << 16) |
      (raw.charCodeAt(offset + 2) << 8) |
      raw.charCodeAt(offset + 3)) >>> 0)
  const width = readU32(16)
  const height = readU32(20)
  if (!width || !height) throw new Error('生成图片无法解码，画布未改动。')
  return { width, height }
}

const decodeImage = (uri: string) => new Promise<{ width: number; height: number }>((resolve, reject) => {
  const image = new Image()
  image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
  image.onerror = () => reject(new Error('生成图片无法解码，画布未改动。'))
  image.src = uri
})

export function normalizeDesignAiVariants(result: DesignAiResult): DesignAiVariant[] {
  if (Array.isArray(result.variants) && result.variants.length > 0) {
    return result.variants
  }
  return [{ width: result.width, height: result.height, layers: result.layers }]
}

async function validateVariantLayers(
  variant: DesignAiVariant,
  assertOwner: () => void,
  decode: (uri: string) => Promise<{ width: number; height: number }>,
): Promise<DesignAiLayer[]> {
  if (![variant.width, variant.height].every(Number.isFinite) || variant.width <= 0 || variant.height <= 0 ||
      !Array.isArray(variant.layers) || !variant.layers.length || variant.layers.length > 17)
    throw new Error('生成结果的画板或图层信息无效。')
  const layers = [...variant.layers].sort((a, b) => a.zIndex - b.zIndex)
  if (layers[0].zIndex !== 0 || new Set(layers.map(layer => layer.zIndex)).size !== layers.length)
    throw new Error('生成结果缺少底图或图层顺序无效。')
  for (const layer of layers) {
    if (!Number.isSafeInteger(layer.zIndex) || layer.zIndex < 0 || !/^data:image\/png;base64,/.test(layer.uri) ||
        ![layer.x, layer.y, layer.width, layer.height].every(Number.isFinite) || layer.x < 0 || layer.y < 0 ||
        layer.width <= 0 || layer.height <= 0 || layer.x + layer.width > variant.width + 1e-8 || layer.y + layer.height > variant.height + 1e-8)
      throw new Error('生成图层的位置或图片格式无效。')
    const image = await decode(layer.uri)
    assertOwner()
    if (image.width !== layer.imageWidth || image.height !== layer.imageHeight)
      throw new Error('生成图片尺寸与图层信息不一致，画布未改动。')
  }
  return layers
}

export async function importDesignAiVariants(
  editor: Editor,
  variants: readonly DesignAiVariant[],
  anchor: Point,
  assertOwner = captureDesignAiOwner(editor),
  decode = decodeImage,
  title = 'AI 设计',
) {
  assertOwner()
  if (![anchor.x, anchor.y].every(Number.isFinite) || !Array.isArray(variants) || !variants.length || variants.length > MAX_IMPORT_VARIANTS) {
    throw new Error('生成结果的变体数量或位置无效。')
  }
  const validated: Array<{ variant: DesignAiVariant; layers: DesignAiLayer[] }> = []
  for (const variant of variants) {
    const layers = await validateVariantLayers(variant, assertOwner, decode)
    validated.push({ variant, layers })
  }
  assertOwner()
  const pageId = editor.state.page
  const totalWidth = validated.reduce((sum, item) => sum + item.variant.width, 0) + VARIANT_GAP * (validated.length - 1)
  const maxHeight = Math.max(...validated.map(item => item.variant.height))
  let cursorX = anchor.x - totalWidth / 2
  const createdNodes: DesignNode[] = []
  const frames: DesignNode[] = []
  let totalLayers = 0

  for (const [index, { variant, layers }] of validated.entries()) {
    const frameY = anchor.y - maxHeight / 2 + (maxHeight - variant.height) / 2
    const frame = node('frame', cursorX, frameY, variant.width, variant.height)
    frame.name = (validated.length > 1 ? `${title} · 方案 ${index + 1}` : title).slice(0, 200)
    frame.fills = []
    const authored = layers.map(layer => {
      const image = node('rectangle', layer.x, layer.y, layer.width, layer.height)
      image.name = layer.name
      // Ark explicitly specifies scaling the crop into this bounding rectangle.
      image.fills = [{ ...paint('#ffffff'), kind: 'image', image: layer.uri, fit: 'stretch' }]
      return image
    })
    frame.children = authored.map(image => image.id)
    createdNodes.push(...authored, frame)
    frames.push(frame)
    totalLayers += authored.length
    cursorX += variant.width + VARIANT_GAP
  }

  const frameIds = frames.map(frame => frame.id)
  const label = validated.length > 1 ? `添加 ${validated.length} 张 AI 设计方案` : '添加 AI 分层设计'
  const commit = editor.change(label, doc => {
    const page = doc.pages.find(item => item.id === pageId)
    if (!page) throw new Error('目标页面已不存在。')
    for (const item of createdNodes) doc.nodes[item.id] = item
    for (const id of frameIds) page.children.push(id)
  }, frameIds)
  if (commit.status !== 'committed') throw new Error('生成结果未能通过文档校验，画布未改动。')
  editor.notify(
    validated.length > 1
      ? `已一次添加 ${validated.length} 张 AI 方案（共 ${totalLayers} 个图层），可单步撤销`
      : `已添加 ${totalLayers} 个 AI 图层，可继续编辑或撤销`,
  )
  return { frameId: frameIds[0], frameIds, count: totalLayers, variantCount: frames.length }
}

export async function importDesignAiLayers(editor: Editor, result: DesignAiResult, anchor: Point,
  assertOwner = captureDesignAiOwner(editor), decode = decodeImage, title = 'AI 设计') {
  const imported = await importDesignAiVariants(
    editor,
    [{ width: result.width, height: result.height, layers: result.layers }],
    anchor,
    assertOwner,
    decode,
    title,
  )
  return { frameId: imported.frameId, count: imported.count }
}
