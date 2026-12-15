import type { InterfaceLocale } from './interface-preference'
import { isDocumentCapacityError, isPreviewCancelledError } from './kernel/error-codes'
import { sourceErrorKind, sourceErrorSummary } from './source-error-text'

/** Short Chinese for raw engine memory strings. A fixed conversion window is not an allocator failure. */
export function canvasStatusLabel(message: string): string {
  if (sourceErrorKind(message) === 'window') return sourceErrorSummary(message)
  if (isPreviewCancelledError(message)) return '预览已取消'
  if (isDocumentCapacityError(message) || /memory allowance|working-memory|wasm memory|out of memory/i.test(message))
    return '内存不足，当前画面已保留'
  return message
}

/** Presentation of the kernel status line. Unknown diagnostics stay verbatim. */
export function presentKernelStatus(message: string, locale: InterfaceLocale = 'zh-CN'): string {
  const labeled = canvasStatusLabel(message)
  if (locale !== 'en') return labeled
  if (labeled === '内存不足，当前画面已保留') return 'Insufficient memory. The current canvas has been retained.'
  if (labeled === '预览已取消') return 'Preview cancelled.'
  if (labeled === 'GPU 浮点图片内存预算超限，已保留可用预览') return 'GPU float-image memory budget exceeded. The usable preview is kept.'
  if (labeled === '当前视口精修受限，已保留缓存画面') return 'Viewport detail is limited. The cached picture is kept.'
  if (sourceErrorKind(message) === 'window') return 'The selection exceeds the fixed conversion window. Choose a smaller page, asset, or subtree from the source list.'
  return labeled
    .replaceAll('正在初始化自研渲染内核…', 'Starting the rendering kernel…')
    .replace(/(\d+) 图层/g, (_, count: string) => `${count} ${count === '1' ? 'layer' : 'layers'}`)
    .replaceAll(' · 已降级', ' · degraded')
    .replaceAll(' · 浮点 · ', ' · float · ')
    .replaceAll('sRGB SDR 预览（HDR/浮点文档数据保留）', 'sRGB SDR preview (HDR and float document data kept)')
}
