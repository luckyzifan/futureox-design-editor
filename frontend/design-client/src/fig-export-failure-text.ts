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
    zh: () => '无法导出原生 .fig：有一层轮廓蒙版带着可见的填充、描边或效果，而 .fig 的轮廓蒙版不会绘制自身样式。请先隐藏该蒙版的自身样式，或改用轮廓／透明度蒙版；也可以选择「丢弃后继续导出」，副本里不再绘制这层蒙版自身的样式。',
    en: () => 'Cannot export native .fig: an outline mask still carries visible fill, stroke or effects, and a .fig outline mask never paints its own style. Hide that mask’s own style, or switch to an outline/alpha mask; you can also choose “Discard and continue exporting”, and the copy stops painting that mask’s own style.',
  },
  {
    match: /FIG export cannot preserve (motion-blur|zoom-blur) effect/,
    zh: m => `无法导出原生 .fig：文档里有${m[1] === 'motion-blur' ? '动感' : '缩放'}模糊效果，而 .fig 没有对应字段。请保留 .fd 原生文件，或选择「丢弃后继续导出」把这一效果从副本里去掉。`,
    en: m => `Cannot export native .fig: the document uses a ${m[1]} effect, which .fig cannot express. Keep the native .fd file, or choose “Discard and continue exporting” to drop that effect from the copy.`,
  },
  {
    match: /FIG export cannot preserve explicit Display P3 compositing space/,
    zh: () => '无法导出原生 .fig：文档显式启用了 Display P3 混合空间，而 .fig 无法保存该设置，重新打开后重叠半透明图层的颜色会改变。请保留 .fd 原生文件，或选择「丢弃后继续导出」在副本中去掉显式混合空间。',
    en: () => 'Cannot export native .fig: the document explicitly uses Display P3 compositing space, which .fig cannot keep, so overlapping translucent layers change color after reopening. Keep the native .fd file, or choose “Discard and continue exporting” to drop the explicit compositing space from the copy.',
  },
  {
    match: /FIG export cannot preserve set-visibility prototype action/,
    zh: () => '无法导出原生 .fig：原型里有「设置可见性」动作，而 .fig 无法写入这种动作。请保留 .fd 原生文件，或选择「丢弃后继续导出」把这些原型动作从副本里去掉。',
    en: () => 'Cannot export native .fig: the prototype uses a “Set Visibility” action that .fig cannot write. Keep the native .fd file, or choose “Discard and continue exporting” to drop those prototype actions from the copy.',
  },
  {
    match: /FIG page references content outside its scope: Missing main component/,
    zh: () => '无法把当前页单独导出为原生 .fig：这一页的实例引用了其他页面上的主组件。请改为导出整个文档，或先把主组件放到同一页。',
    en: () => 'Cannot export this page alone as native .fig: instances on it reference main components that live on another page. Export the whole document instead, or move the main components onto this page.',
  },
  {
    match: /FIG cannot locate component override/,
    zh: () => '无法导出原生 .fig：某个组件实例的覆盖指向主组件中不存在的图层。请保留 .fd 原生文件，或选择「丢弃后继续导出」把无法定位的覆盖从副本中去掉。',
    en: () => 'Cannot export native .fig: a component instance has an override that points to a layer missing from its main component. Keep the native .fd file, or choose “Discard and continue exporting” to drop the unresolvable override from the copy.',
  },
  {
    match: /FIG schema cannot encode ([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)/,
    zh: m => `无法导出原生 .fig：编码器无法写入 ${m[1]} 的 ${m[2]} 字段。请保留 .fd 原生文件。`,
    en: m => `Cannot export native .fig: the encoder cannot write field ${m[2]} of ${m[1]}. Keep the native .fd file.`,
  },
  {
    match: /FIG (?:兼容)?导出 处理超过 (\d+) 秒预算/,
    zh: m => `无法导出原生 .fig：生成时间超过 ${m[1]} 秒预算，已停止。请拆分文档或页面后重试。`,
    en: m => `Cannot export native .fig: generation exceeded the ${m[1]}-second budget and was stopped. Split the document or page and try again.`,
  },
  {
    match: /FIG (?:兼容)?导出 (?:工作进程失败|响应无法读取)/,
    zh: () => '无法导出原生 .fig：导出进程失败或响应无法读取。请重试；如果仍然失败，请保留 .fd 原生文件并拆分文档后再试。',
    en: () => 'Cannot export native .fig: the export worker failed or its response could not be read. Try again; if it still fails, keep the native .fd file and split the document before retrying.',
  },
  {
    match: /FIG (?:兼容)?导出(?:结果无效或超过 \d+ MB|兼容报告无效|丢弃报告无效)/,
    zh: () => '无法导出原生 .fig：导出结果或兼容报告无效，未写出任何文件。请重试；如果仍然失败，请保留 .fd 原生文件。',
    en: () => 'Cannot export native .fig: the export result or compatibility report was invalid, so no file was written. Try again; if it still fails, keep the native .fd file.',
  },
]

/** Refusals the explicit compatibility `.fig` export resolves by discarding the
 * named feature. Every other refusal has no continue path and keeps refusing. */
const DISCARDABLE: readonly RegExp[] = [
  /FIG export cannot preserve explicit Display P3 compositing space/,
  /FIG export cannot preserve (?:motion-blur|zoom-blur) effect/,
  /FIG export cannot preserve set-visibility prototype action/,
  /FIG export cannot preserve a painted or hidden Sketch outline mask/,
  /FIG cannot locate component override/,
]

/** True when the caller may offer “discard and continue exporting” for this
 * refusal. The compatibility export still fails closed on anything else. */
export function figExportDiscardableRefusal(error: unknown): boolean {
  const text = errorText(error)
  return DISCARDABLE.some(entry => entry.test(text))
}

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

/** A native `.fig` export failure must always explain itself, including
 * worker/validation failures that do not match a kernel refusal token. */
export function figExportFailureNotice(error: unknown, locale: InterfaceLocale): string {
  const localized = figExportFailureText(error, locale)
  if (localized) return localized
  const detail = errorText(error).trim()
    .replace(/^(?:Error:\s*)?(?:unsupported:\s*)?/i, '').trim()
  if (locale === 'en') return detail ? `Cannot export native .fig: ${detail}` : 'Cannot export native .fig.'
  return detail ? `无法导出原生 .fig：${detail}` : '无法导出原生 .fig。'
}
