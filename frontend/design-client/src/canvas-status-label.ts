import type { InterfaceLocale } from './interface-preference'
import { isDocumentCapacityError, isPreviewCancelledError } from './kernel/error-codes'
import { sourceErrorKind, sourceErrorSummary } from './source-error-text'

/** Exact decoded-image budget refusal shared by status and retained-frame pressure checks. */
export const DECODED_IMAGE_BUDGET_FAILURE = /^Decoded image budget exceeded(?:: [0-9]{1,10}x[0-9]{1,10} source pixels cannot fit without loss; automatic downsampling is disabled)?$/

/** Inspect only the bounded engine message, never a prefixed or private payload. */
export function isDecodedImageBudgetFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message
    : typeof error === 'string' ? error
      : typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : String(error)
  return DECODED_IMAGE_BUDGET_FAILURE.test(message)
}

/** Exact kernel budget refusals, presented in the interface language. The
 * refusal itself stays explicit; only its wording is localized. */
const KERNEL_BUDGET_FAILURES: ReadonlyArray<readonly [RegExp, string, string]> = [
  [DECODED_IMAGE_BUDGET_FAILURE,
    '图片解码超出像素预算，当前画面已保留', 'Decoded image budget exceeded. The current picture is retained.'],
  [/^Compositing memory budget exceeded$/,
    '合成内存预算超限，当前画面已保留', 'Compositing memory budget exceeded. The current picture is retained.'],
]

/** Localized wording for an exact kernel budget refusal, or undefined. */
export function kernelBudgetFailureText(message: string, locale: InterfaceLocale = 'zh-CN'): string | undefined {
  const match = KERNEL_BUDGET_FAILURES.find(([pattern]) => pattern.test(message))
  return match ? (locale === 'en' ? match[2] : match[1]) : undefined
}

/** Short Chinese for raw engine memory and kernel validation strings. A fixed conversion window is not an allocator failure. */
export function canvasStatusLabel(message: string): string {
  if (sourceErrorKind(message) === 'window') return sourceErrorSummary(message)
  if (isPreviewCancelledError(message)) return '预览已取消'
  const stripped = message.startsWith('Error: ') ? message.slice(7) : message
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
  const budget = kernelBudgetFailureText(message, 'zh-CN')
  if (budget) return budget
  if (isDocumentCapacityError(message) || /memory allowance|working-memory|wasm memory|out of memory/i.test(message))
    return '内存不足，当前画面已保留'
  return message
}

/** Presentation of the kernel status line. Unknown diagnostics stay verbatim. */
export function presentKernelStatus(message: string, locale: InterfaceLocale = 'zh-CN'): string {
  const budget = kernelBudgetFailureText(message, locale)
  if (budget) return budget
  const labeled = canvasStatusLabel(message)
  if (locale !== 'en') return labeled
  if (labeled === '内存不足，当前画面已保留') return 'Insufficient memory. The current canvas has been retained.'
  if (labeled === '预览已取消') return 'Preview cancelled.'
  if (labeled === '图片解码超出像素预算，当前画面已保留') return 'Decoded image budget exceeded. The current picture is retained.'
  if (labeled === 'GPU 浮点图片内存预算超限，已保留可用预览') return 'GPU float-image memory budget exceeded. The usable preview is kept.'
  if (labeled === '当前视口超出渲染限制，暂时无法显示画面') return 'Rendering limits prevent this viewport from being displayed.'
  if (labeled === '当前视口精修受限，已保留缓存画面') return 'Viewport detail is limited. The cached picture is kept.'
  if (sourceErrorKind(message) === 'window') return 'The selection exceeds the fixed conversion window. Choose a smaller page, asset, or subtree from the source list.'
  return labeled
    .replaceAll('正在初始化自研渲染内核…', 'Starting the rendering kernel…')
    .replaceAll('正在绘制画布…', 'Drawing the canvas…')
    .replace(/(\d+) 图层/g, (_, count: string) => `${count} ${count === '1' ? 'layer' : 'layers'}`)
    .replaceAll(' · 已降级', ' · degraded')
    .replaceAll(' · 浮点 · ', ' · float · ')
    .replaceAll('sRGB SDR 预览（HDR/浮点文档数据保留）', 'sRGB SDR preview (HDR and float document data kept)')
}
