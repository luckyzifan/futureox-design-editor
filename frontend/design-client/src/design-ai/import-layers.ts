import type { Editor } from '../engine'
import { captureImageImportAnchor } from '../append-image-files'
import { isProtectedPage } from '../fig-document'
import { figmaDevMode } from '../figma-dev-mode'
import { interfacePreference, type InterfaceLocale } from '../interface-preference'
import { isEffectivelyLocked } from '../layer-lock'
import { node, paint, type DesignNode, type Point } from '../model'
import { hasPendingEdits } from '../pending-edits'
import type { DesignAiLayer, DesignAiResult, DesignAiVariant } from './types'

const MAX_IMPORT_VARIANTS = 4
const VARIANT_GAP = 48
const MAX_PNG_DIMENSION = 65536
const MAX_LAYER_NAME_CHARS = 200
const UNSAFE_NAME_RE = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

const IMPORT_COPY: Readonly<Record<InterfaceLocale, {
  readOnlyFallback: string
  devModeBlocked: string
  protectedPageBlocked: string
  canvasChanged: string
  pendingEdits: string
  decodeFailed: string
  invalidBoard: string
  invalidOrder: string
  invalidLayer: string
  sizeMismatch: string
  invalidVariants: string
  defaultTitle: string
  defaultLayerName: (index: number) => string
  variantFrameName: (title: string, index: number) => string
  undoMultiple: (count: number) => string
  undoSingle: string
  missingPage: string
  validationFailed: string
  notifyMultiple: (variants: number, layers: number) => string
  notifySingle: (layers: number) => string
}>> = {
  'zh-CN': {
    readOnlyFallback: '当前文档为只读，无法执行图像写入操作。',
    devModeBlocked: '开发模式只能查看，不能修改文档',
    protectedPageBlocked: '当前页面为受保护的外部组件库或内部页，无法写入图层。',
    canvasChanged: '生成期间画布已变化。结果已保留，可点击“添加到当前画布”。',
    pendingEdits: '请先完成画布上的输入或操作，再添加生成结果。',
    decodeFailed: '生成图片无法解码，画布未改动。',
    invalidBoard: '生成结果的画板或图层信息无效。',
    invalidOrder: '生成结果缺少底图或图层顺序无效。',
    invalidLayer: '生成图层的位置或图片格式无效。',
    sizeMismatch: '生成图片尺寸与图层信息不一致，画布未改动。',
    invalidVariants: '生成结果的变体数量或位置无效。',
    defaultTitle: 'AI 设计',
    defaultLayerName: index => `图层 ${index}`,
    variantFrameName: (title, index) => `${title} · 方案 ${index}`,
    undoMultiple: count => `添加 ${count} 张 AI 设计方案`,
    undoSingle: '添加 AI 分层设计',
    missingPage: '目标页面已不存在。',
    validationFailed: '生成结果未能通过文档校验，画布未改动。',
    notifyMultiple: (variants, layers) => `已一次添加 ${variants} 张 AI 方案（共 ${layers} 个图层），可单步撤销`,
    notifySingle: layers => `已添加 ${layers} 个 AI 图层，可继续编辑或撤销`,
  },
  en: {
    readOnlyFallback: 'This document is read-only; image write operations are unavailable.',
    devModeBlocked: 'Dev Mode is read-only and cannot modify the document.',
    protectedPageBlocked: 'This page is a protected external library or internal page and cannot receive layers.',
    canvasChanged: 'The canvas changed during generation. Results are preserved; click "Add to canvas" to insert them.',
    pendingEdits: 'Finish current canvas input or editing before inserting generated results.',
    decodeFailed: 'Generated image could not be decoded; the canvas was not modified.',
    invalidBoard: 'Generated variant board or layer metadata is invalid.',
    invalidOrder: 'Generated result is missing a base layer or has invalid z-index ordering.',
    invalidLayer: 'Generated layer geometry or image format is invalid.',
    sizeMismatch: 'Generated image dimensions do not match layer metadata; the canvas was not modified.',
    invalidVariants: 'Generated variant count or anchor position is invalid.',
    defaultTitle: 'AI Design',
    defaultLayerName: index => `Layer ${index}`,
    variantFrameName: (title, index) => `${title} · Variant ${index}`,
    undoMultiple: count => `Add ${count} AI design variants`,
    undoSingle: 'Add AI layered design',
    missingPage: 'Target page no longer exists.',
    validationFailed: 'Generated result failed document validation; the canvas was not modified.',
    notifyMultiple: (variants, layers) => `Added ${variants} AI variants (${layers} layers total) in one undo step`,
    notifySingle: layers => `Added ${layers} AI layers; continue editing or undo`,
  },
}

function currentImportLocale(): InterfaceLocale {
  const raw = interfacePreference.getSnapshot().locale
  return typeof raw === 'string' && /^en(?:$|[-_])/i.test(raw.trim()) ? 'en' : 'zh-CN'
}

function stripLoneSurrogates(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value[i] + value[i + 1]
        i += 1
      }
    } else if (code < 0xdc00 || code > 0xdfff) {
      out += value[i]
    }
  }
  return out
}

function sanitizeLayerName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const cleaned = stripLoneSurrogates(raw).replace(UNSAFE_NAME_RE, '').trim().slice(0, MAX_LAYER_NAME_CHARS)
  return cleaned || fallback
}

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
  let maxRight = -Infinity
  let hasFiniteRight = false
  let sumY = 0
  let count = 0
  for (const id of page.children) {
    const child = editor.state.doc.nodes[id]
    if (!child) continue
    const x = child.transform[4]
    const y = child.transform[5]
    if (Number.isFinite(x) && Number.isFinite(child.width)) {
      maxRight = Math.max(maxRight, x + child.width)
      hasFiniteRight = true
    }
    if (Number.isFinite(y) && Number.isFinite(child.height)) {
      sumY += y + child.height / 2
      count += 1
    }
  }
  return { x: (hasFiniteRight ? maxRight : 0) + VARIANT_GAP, y: count > 0 ? sumY / count : 0 }
}

export function designAiWriteBlockReason(editor: Editor): string | undefined {
  const copy = IMPORT_COPY[currentImportLocale()]
  if (editor.readOnly) return editor.readOnlyMessage || copy.readOnlyFallback
  if (interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode()) {
    return copy.devModeBlocked
  }
  const pageId = editor.state.page
  if (!editor.state.doc.pages.some(item => item.id === pageId) || isProtectedPage(editor.state.doc, pageId)) {
    return copy.protectedPageBlocked
  }
  return undefined
}

/** Network replies may finish after editing, navigation, undo or document open. */
export function captureDesignAiOwner(editor: Editor) {
  const doc = editor.state.doc, page = editor.state.page, revision = editor.state.version, session = editor.sessionGeneration
  return () => {
    const copy = IMPORT_COPY[currentImportLocale()]
    const blocked = designAiWriteBlockReason(editor)
    if (blocked) throw new Error(blocked)
    if (editor.state.doc !== doc || editor.state.page !== page || editor.state.version !== revision || editor.sessionGeneration !== session)
      throw new Error(copy.canvasChanged)
    if (editor.state.busy || editor.interactionActive || hasPendingEdits(editor))
      throw new Error(copy.pendingEdits)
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
  const copy = IMPORT_COPY[currentImportLocale()]
  if (typeof uri !== 'string' || !uri.startsWith(PNG_PREFIX)) {
    throw new Error(copy.decodeFailed)
  }
  const encoded = uri.slice(PNG_PREFIX.length)
  let raw: string
  try {
    // Only the first 33 bytes (44 base64 chars) are required to inspect signature + IHDR.
    raw = atob(encoded.slice(0, 48))
  } catch {
    throw new Error(copy.decodeFailed)
  }
  if (raw.length < 24) throw new Error(copy.decodeFailed)
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (raw.charCodeAt(i) !== PNG_SIGNATURE[i]) throw new Error(copy.decodeFailed)
  }
  const readU32 = (offset: number) =>
    (((raw.charCodeAt(offset) << 24) |
      (raw.charCodeAt(offset + 1) << 16) |
      (raw.charCodeAt(offset + 2) << 8) |
      raw.charCodeAt(offset + 3)) >>> 0)
  if (readU32(8) !== 13 || raw.slice(12, 16) !== 'IHDR') throw new Error(copy.decodeFailed)
  const width = readU32(16)
  const height = readU32(20)
  if (!width || !height || width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION) throw new Error(copy.decodeFailed)
  return { width, height }
}

const decodeImage = (uri: string) => new Promise<{ width: number; height: number }>((resolve, reject) => {
  const image = new Image()
  image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
  image.onerror = () => reject(new Error(IMPORT_COPY[currentImportLocale()].decodeFailed))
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
  const copy = IMPORT_COPY[currentImportLocale()]
  if (![variant.width, variant.height].every(Number.isFinite) || variant.width <= 0 || variant.height <= 0 ||
      !Array.isArray(variant.layers) || !variant.layers.length || variant.layers.length > 17)
    throw new Error(copy.invalidBoard)
  const layers = [...variant.layers].sort((a, b) => a.zIndex - b.zIndex)
  if (layers[0].zIndex !== 0 || new Set(layers.map(layer => layer.zIndex)).size !== layers.length)
    throw new Error(copy.invalidOrder)
  for (const layer of layers) {
    if (!Number.isSafeInteger(layer.zIndex) || layer.zIndex < 0 || !/^data:image\/png;base64,/.test(layer.uri) ||
        ![layer.x, layer.y, layer.width, layer.height].every(Number.isFinite) || layer.x < 0 || layer.y < 0 ||
        layer.width <= 0 || layer.height <= 0 || layer.x + layer.width > variant.width + 1e-8 || layer.y + layer.height > variant.height + 1e-8)
      throw new Error(copy.invalidLayer)
    const image = await decode(layer.uri)
    assertOwner()
    if (image.width !== layer.imageWidth || image.height !== layer.imageHeight)
      throw new Error(copy.sizeMismatch)
  }
  return layers
}

export async function importDesignAiVariants(
  editor: Editor,
  variants: readonly DesignAiVariant[],
  anchor: Point,
  assertOwner = captureDesignAiOwner(editor),
  decode = decodeImage,
  title?: string,
) {
  const copy = IMPORT_COPY[currentImportLocale()]
  assertOwner()
  if (![anchor.x, anchor.y].every(Number.isFinite) || !Array.isArray(variants) || !variants.length || variants.length > MAX_IMPORT_VARIANTS) {
    throw new Error(copy.invalidVariants)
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
  const safeTitle = sanitizeLayerName(title, copy.defaultTitle)

  for (const [index, { variant, layers }] of validated.entries()) {
    const frameY = anchor.y - maxHeight / 2 + (maxHeight - variant.height) / 2
    const frame = node('frame', cursorX, frameY, variant.width, variant.height)
    frame.name = (validated.length > 1 ? copy.variantFrameName(safeTitle, index + 1) : safeTitle).slice(0, MAX_LAYER_NAME_CHARS)
    frame.fills = []
    const authored = layers.map((layer, layerIndex) => {
      const image = node('rectangle', layer.x, layer.y, layer.width, layer.height)
      image.name = sanitizeLayerName(layer.name, copy.defaultLayerName(layerIndex + 1))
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
  const label = validated.length > 1 ? copy.undoMultiple(validated.length) : copy.undoSingle
  const commit = editor.change(label, doc => {
    const page = doc.pages.find(item => item.id === pageId)
    if (!page) throw new Error(copy.missingPage)
    for (const item of createdNodes) doc.nodes[item.id] = item
    for (const id of frameIds) page.children.push(id)
  }, frameIds)
  if (commit.status !== 'committed') throw new Error(copy.validationFailed)
  editor.notify(
    validated.length > 1
      ? copy.notifyMultiple(validated.length, totalLayers)
      : copy.notifySingle(totalLayers),
  )
  return { frameId: frameIds[0], frameIds, count: totalLayers, variantCount: frames.length }
}

export async function importDesignAiLayers(editor: Editor, result: DesignAiResult, anchor: Point,
  assertOwner = captureDesignAiOwner(editor), decode = decodeImage, title?: string) {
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
