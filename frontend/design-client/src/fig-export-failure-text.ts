import type { InterfaceLocale } from './interface-preference'

/** Kernel refusals a native `.fig` export can return. Each entry matches one
 * refusal so an unrelated failure keeps its existing handling. */
const ENTRIES: readonly { match: RegExp; zh: (m: RegExpExecArray) => string; en: (m: RegExpExecArray) => string }[] = [
  {
    match: /FIG export cannot preserve Sketch Ignore Underlying Mask/,
    zh: () => '无法导出原生 .fig：文档里有图层设置了「忽略底层蒙版」，而 .fig 没有对应字段。请先把这些图层和被遮罩的同级图层放进同一个蒙版组，或保留 .fd 原生文件。',
    en: () => 'Cannot export native .fig: a layer uses “Ignore Underlying Mask”, which .fig cannot express. Wrap the masked siblings in a Mask group first, or keep the native .fd file.',
  },
  {
    match: /FIG export cannot preserve a painted or hidden Sketch outline mask/,
    zh: () => '无法导出原生 .fig：有一层轮廓蒙版带着可见的填充、描边或效果，而 .fig 的轮廓蒙版不会绘制自身样式。请先隐藏该蒙版的自身样式，或改用轮廓／透明度蒙版。',
    en: () => 'Cannot export native .fig: an outline mask still carries visible fill, stroke or effects, and a .fig outline mask never paints its own style. Hide that mask’s own style, or switch to an outline/alpha mask.',
  },
  {
    match: /FIG page references content outside its scope: Missing main component/,
    zh: () => '无法把当前页单独导出为原生 .fig：这一页的实例引用了其他页面上的主组件。请改为导出整个文档，或先把主组件放到同一页。',
    en: () => 'Cannot export this page alone as native .fig: instances on it reference main components that live on another page. Export the whole document instead, or move the main components onto this page.',
  },
  {
    match: /FIG schema cannot encode ([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)/,
    zh: m => `无法导出原生 .fig：编码器无法写入 ${m[1]} 的 ${m[2]} 字段。请保留 .fd 原生文件。`,
    en: m => `Cannot export native .fig: the encoder cannot write field ${m[2]} of ${m[1]}. Keep the native .fd file.`,
  },
]

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : String(error ?? '')
}

/** Localized zh-CN/en explanation for a native `.fig` export refusal.
 * Returns undefined for other error kinds so callers keep their existing handling. */
export function figExportFailureText(error: unknown, locale: InterfaceLocale): string | undefined {
  const text = errorText(error)
  for (const entry of ENTRIES) {
    const match = entry.match.exec(text)
    if (match) return (locale === 'en' ? entry.en : entry.zh)(match)
  }
  return undefined
}
