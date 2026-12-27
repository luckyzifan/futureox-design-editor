import type { InterfaceLocale } from './interface-preference'
import type { DesignDocument, DesignNode } from './model'
import { isDocumentCapacityError, isPreviewCancelledError } from './kernel/error-codes'
import { sourceErrorKind, sourceErrorSummary } from './source-error-text'

/** Exact kernel error emitted when an image fill/stroke has no bound image asset. */
const MISSING_IMAGE_ASSET_RAW = 'Image fill has no asset'
const MISSING_IMAGE_ASSET_ZH = '图片填充缺少图片资源'
const MISSING_IMAGE_ASSET_EN = 'Image fill is missing its image asset'
const MAX_MISSING_IMAGE_SCAN_NODES = 50_000
const MAX_LAYER_LABEL_CHARS = 32

const MISSING_IMAGE_ASSET_COPY: Record<InterfaceLocale, {
  base: string
  single: (name: string) => string
  multiple: (first: string, count: number) => string
}> = {
  'zh-CN': {
    base: MISSING_IMAGE_ASSET_ZH,
    single: name => `${MISSING_IMAGE_ASSET_ZH}（图层：${name}）`,
    multiple: (first, count) => `${MISSING_IMAGE_ASSET_ZH}（图层：${first} 等 ${count} 个图层）`,
  },
  en: {
    base: MISSING_IMAGE_ASSET_EN,
    single: name => `${MISSING_IMAGE_ASSET_EN} (Layer: ${name})`,
    multiple: (first, count) => `${MISSING_IMAGE_ASSET_EN} (Layer: ${first} and ${count - 1} more)`,
  },
}

function stripErrorPrefix(message: string): string {
  return message.startsWith('Error: ') ? message.slice(7) : message
}

export function isMissingImageAssetFailure(message: string): boolean {
  const stripped = stripErrorPrefix(message)
  return stripped === MISSING_IMAGE_ASSET_RAW || stripped === MISSING_IMAGE_ASSET_ZH
}

function hasMissingImageAssetPaint(node: DesignNode): boolean {
  const isMissing = (paint: { kind: string; visible?: boolean; image?: string } | undefined) =>
    !!paint && paint.kind === 'image' && paint.visible !== false && !paint.image
  return (node.fills?.some(fill => isMissing(fill)) ?? false) ||
    (node.strokes?.some(stroke => stroke.visible !== false && isMissing(stroke.paint)) ?? false)
}

/** Collect bounded display names of visible layers on the active page whose
 * visible image fill or stroke is missing its asset URI. */
export function missingImageAssetLayerNames(doc: DesignDocument, pageId?: string): string[] {
  const page = (pageId ? doc.pages.find(item => item.id === pageId) : undefined) ?? doc.pages[0]
  if (!page) return []
  const names: string[] = []
  const seen = new Set<string>()
  const stack: string[] = []
  for (let i = page.children.length - 1; i >= 0; i--) stack.push(page.children[i])
  let scanned = 0
  while (stack.length > 0 && scanned < MAX_MISSING_IMAGE_SCAN_NODES) {
    const id = stack.pop()
    if (!id || seen.has(id)) continue
    seen.add(id)
    scanned++
    const layer = doc.nodes[id]
    if (!layer || layer.visible === false) continue
    if (hasMissingImageAssetPaint(layer)) {
      const raw = (layer.name || layer.kind || layer.id).trim()
      names.push(raw.length > MAX_LAYER_LABEL_CHARS ? `${raw.slice(0, MAX_LAYER_LABEL_CHARS - 1)}…` : raw)
    }
    if (layer.children?.length) {
      for (let i = layer.children.length - 1; i >= 0; i--) stack.push(layer.children[i])
    }
  }
  return names
}

/** Exact decoded-image budget refusal shared by status and retained-frame pressure checks. */
export const DECODED_IMAGE_BUDGET_FAILURE = /^Decoded image budget exceeded(?:: [0-9]{1,10}x[0-9]{1,10} source pixels cannot fit without loss; automatic downsampling is disabled)?$/

/** Inspect only the bounded engine message, never a prefixed or private payload. */
export function isDecodedImageBudgetFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message
    : typeof error === 'string' ? error
      : typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : String(error)
  return DECODED_IMAGE_BUDGET_FAILURE.test(stripErrorPrefix(message))
}

const DECODED_IMAGE_FIRST_FRAME_COPY: Record<InterfaceLocale, string> = {
  'zh-CN': '源图超出图片解码像素预算，首帧画布无法无损显示（文档已打开，可在图层中隐藏或替换大图后继续编辑）',
  en: 'A source image exceeds the decoded pixel budget, so the first canvas frame cannot be displayed losslessly (the document is open; hide or replace the oversized image in Layers to continue editing).',
}
const COMPOSITING_FIRST_FRAME_COPY: Record<InterfaceLocale, string> = {
  'zh-CN': '合成内存预算超限，当前视口暂无法显示首帧',
  en: 'Compositing memory budget exceeded, so the first canvas frame cannot be displayed.',
}

/** Exact kernel budget refusals, presented in the interface language. The
 * refusal itself stays explicit; only its wording is localized. */
const KERNEL_BUDGET_FAILURES: ReadonlyArray<readonly [
  RegExp,
  Record<InterfaceLocale, string>,
  Record<InterfaceLocale, string>,
]> = [
  [DECODED_IMAGE_BUDGET_FAILURE,
    { 'zh-CN': '图片解码超出像素预算，当前画面已保留', en: 'Decoded image budget exceeded. The current picture is retained.' },
    DECODED_IMAGE_FIRST_FRAME_COPY],
  [/^Compositing memory budget exceeded$/,
    { 'zh-CN': '合成内存预算超限，当前画面已保留', en: 'Compositing memory budget exceeded. The current picture is retained.' },
    COMPOSITING_FIRST_FRAME_COPY],
]

/** Localized wording for an exact kernel budget refusal, or undefined. */
export function kernelBudgetFailureText(
  message: string,
  locale: InterfaceLocale = 'zh-CN',
  retained = true,
): string | undefined {
  const stripped = stripErrorPrefix(message)
  const match = KERNEL_BUDGET_FAILURES.find(([pattern]) => pattern.test(stripped))
  if (!match) return undefined
  return retained ? match[1][locale] : match[2][locale]
}

/** Controlled first-frame explanation when a known kernel budget refusal
 * prevents the opening picture from rendering while keeping the workspace operable. */
export function firstFrameFailureText(message: string, locale: InterfaceLocale = 'zh-CN'): string | undefined {
  return kernelBudgetFailureText(message, locale, false)
}

/** Short Chinese for raw engine memory and kernel validation strings. A fixed conversion window is not an allocator failure. */
export function canvasStatusLabel(message: string): string {
  if (sourceErrorKind(message) === 'window') return sourceErrorSummary(message)
  if (isPreviewCancelledError(message)) return '预览已取消'
  const stripped = stripErrorPrefix(message)
  if (stripped === MISSING_IMAGE_ASSET_RAW) {
    return MISSING_IMAGE_ASSET_ZH
  }
  if (stripped === 'Tilt with perspective requires solid vector layers without other enabled effects') {
    return '带透视的 3D 倾斜 / 挤出仅支持纯矢量图层，且不能与其他已启用的效果同时使用'
  }
  if (stripped === 'Text requires one continuous path') {
    return '路径文本仅支持单条连续路径，不支持分叉或多轮廓路径'
  }
  if (stripped === 'Prototype change-to destination must be a component') {
    return '无法切换变体：目标必须是组件变体'
  }
  if (stripped === 'Action target not found') {
    return '无法应用交互：未找到有效的原型目标'
  }
  if (stripped === 'Invalid directional transition') {
    return '无法应用交互：过渡动画样式无效'
  }
  if (stripped === 'Invalid external prototype URL or target') {
    return '无法应用交互：外部链接地址或打开方式无效'
  }
  if (stripped === 'Native preparation session limit exceeded') {
    return '原生渲染会话已达上限，请关闭多余预览或重试'
  }
  const budget = kernelBudgetFailureText(message, 'zh-CN')
  if (budget) return budget
  if (isDocumentCapacityError(message) || /memory allowance|working-memory|wasm memory|out of memory/i.test(message))
    return '内存不足，当前画面已保留'
  return message
}

/** Presentation of the kernel status line. Unknown diagnostics stay verbatim. */
export function presentKernelStatus(
  message: string,
  locale: InterfaceLocale = 'zh-CN',
  context?: { document?: DesignDocument; pageId?: string; retained?: boolean },
): string {
  const budget = kernelBudgetFailureText(message, locale, context?.retained ?? true)
  if (budget) return budget
  if (isMissingImageAssetFailure(message)) {
    const copy = MISSING_IMAGE_ASSET_COPY[locale]
    const layers = context?.document ? missingImageAssetLayerNames(context.document, context.pageId) : []
    if (layers.length === 1) return copy.single(layers[0])
    if (layers.length > 1) return copy.multiple(layers[0], layers.length)
    return copy.base
  }
  const labeled = canvasStatusLabel(message)
  if (locale !== 'en') return labeled
  if (labeled === '内存不足，当前画面已保留') return 'Insufficient memory. The current canvas has been retained.'
  if (labeled === '预览已取消') return 'Preview cancelled.'
  if (labeled === '图片解码超出像素预算，当前画面已保留') return 'Decoded image budget exceeded. The current picture is retained.'
  if (labeled === DECODED_IMAGE_FIRST_FRAME_COPY['zh-CN']) return DECODED_IMAGE_FIRST_FRAME_COPY.en
  if (labeled === COMPOSITING_FIRST_FRAME_COPY['zh-CN']) return COMPOSITING_FIRST_FRAME_COPY.en
  if (labeled === 'GPU 浮点图片内存预算超限，已保留可用预览') return 'GPU float-image memory budget exceeded. The usable preview is kept.'
  if (labeled === '当前视口超出渲染限制，暂时无法显示画面') return 'Rendering limits prevent this viewport from being displayed.'
  if (labeled === '当前视口精修受限，已保留缓存画面') return 'Viewport detail is limited. The cached picture is kept.'
  if (labeled === '原生渲染会话已达上限，请关闭多余预览或重试') return 'Native preparation session limit exceeded.'
  if (sourceErrorKind(message) === 'window') return 'The selection exceeds the fixed conversion window. Choose a smaller page, asset, or subtree from the source list.'
  return labeled
    .replaceAll('正在初始化自研渲染内核…', 'Starting the rendering kernel…')
    .replaceAll('正在绘制画布…', 'Drawing the canvas…')
    .replace(/(\d+) 图层/g, (_, count: string) => `${count} ${count === '1' ? 'layer' : 'layers'}`)
    .replaceAll(' · 已降级', ' · degraded')
    .replaceAll(' · 浮点 · ', ' · float · ')
    .replaceAll('sRGB SDR 预览（HDR/浮点文档数据保留）', 'sRGB SDR preview (HDR and float document data kept)')
}
