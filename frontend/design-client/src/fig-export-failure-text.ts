import type { InterfaceLocale } from './interface-preference'
import { bilingual } from './sketch-compat-messages'

type RefusalText = { match: RegExp; zh: (m: RegExpExecArray) => string; en: (m: RegExpExecArray) => string }

const REFUSALS: readonly RefusalText[] = [
  {
    match: /FIG export cannot preserve Sketch Ignore Underlying Mask/,
    zh: () => '无法导出原生 .fig：文档里有图层设置了「忽略底层蒙版」，而 .fig 没有对应字段。请先把这些图层和被遮罩的同级图层放进同一个蒙版组，保留 .fd 原生文件，或选择「丢弃后继续导出」去掉该蒙版链中断设置。',
    en: () => 'Cannot export native .fig: a layer uses “Ignore Underlying Mask”, which .fig cannot express. Wrap the masked siblings in a Mask group first, keep the native .fd file, or choose “Discard and continue exporting” to drop that mask-chain break from the copy.',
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
    match: /FIG export cannot preserve color-controls effect/,
    zh: () => '无法导出原生 .fig：文档里有颜色调整（color-controls）效果，而 .fig 没有对应字段。请保留 .fd 原生文件，或选择「丢弃后继续导出」把这一效果从副本里去掉。',
    en: () => 'Cannot export native .fig: the document uses a color-controls effect, which .fig cannot express. Keep the native .fd file, or choose “Discard and continue exporting” to drop that effect from the copy.',
  },
  {
    match: /FIG export cannot preserve set-visibility prototype action/,
    zh: () => '无法导出原生 .fig：原型里有「设置可见性」动作，而 .fig 无法写入这种动作。请保留 .fd 原生文件，或选择「丢弃后继续导出」把这些原型动作从副本里去掉。',
    en: () => 'Cannot export native .fig: the prototype uses a “Set Visibility” action that .fig cannot write. Keep the native .fd file, or choose “Discard and continue exporting” to drop those prototype actions from the copy.',
  },
  {
    match: /FIG export cannot preserve editable Sketch Fade/,
    zh: () => '无法导出原生 .fig：文档里有可编辑的 Sketch 渐隐（Fade）效果，而 .fig 没有对应字段。请保留 .fd 原生文件，或选择「丢弃后继续导出」把该渐隐效果从副本里去掉。',
    en: () => 'Cannot export native .fig: the document uses an editable Sketch Fade effect, which .fig cannot express. Keep the native .fd file, or choose “Discard and continue exporting” to drop that fade effect from the copy.',
  },
  {
    match: /FIG export cannot preserve editable Sketch Data bindings or datasets/,
    zh: () => '无法导出原生 .fig：文档里有可编辑的 Sketch 数据绑定或数据集，而 .fig 没有对应字段。请保留 .fd 原生文件，或选择「丢弃后继续导出」去掉数据绑定与数据集。',
    en: () => 'Cannot export native .fig: the document uses editable Sketch data bindings or datasets, which .fig cannot express. Keep the native .fd file, or choose “Discard and continue exporting” to drop the bindings and datasets from the copy.',
  },
  {
    match: /FIG export cannot preserve populated slot contents(?: on instance `([^`]+)`)?/,
    zh: m => m[1]
      ? `无法导出原生 .fig：实例 ${m[1]} 的插槽里有已填充内容，而 .fig 无法保留这些覆盖。请保留 .fd 原生文件，清空该实例的插槽覆盖，或选择「丢弃后继续导出」在副本中去掉这些插槽内容。`
      : '无法导出原生 .fig：实例的插槽里有已填充内容，而 .fig 无法保留这些覆盖。请保留 .fd 原生文件，清空插槽覆盖，或选择「丢弃后继续导出」在副本中去掉这些插槽内容。',
    en: m => m[1]
      ? `Cannot export native .fig: instance ${m[1]} has populated slot contents that .fig cannot preserve. Keep the native .fd file, clear that instance’s slot overrides, or choose “Discard and continue exporting” to drop those slot contents from the copy.`
      : 'Cannot export native .fig: an instance has populated slot contents that .fig cannot preserve. Keep the native .fd file, clear the slot overrides, or choose “Discard and continue exporting” to drop those slot contents from the copy.',
  },
  {
    match: /FIG export cannot preserve editable connectors?/,
    zh: () => '无法导出原生 .fig：文档里有可编辑连接线，而 .fig 不能保留连接线的可编辑关系。请保留 .fd 原生文件，移除连接线后重试，或选择「丢弃后继续导出」在副本中去掉连接线。',
    en: () => 'Cannot export native .fig: the document contains editable connectors whose editable relationship .fig cannot preserve. Keep the native .fd file, remove the connectors and try again, or choose “Discard and continue exporting” to drop the connectors from the copy.',
  },
  {
    match: /FIG export cannot preserve (?:editable vector brush|path text|repeat group)(?: on layer `([^`]+)`)?/,
    zh: m => m[1]
      ? `无法导出原生 .fig：图层 ${m[1]} 含有 .fig 无法保留的可编辑内容（矢量画笔、路径文字或重复组）。请保留 .fd 原生文件，先移除该内容后重试，或选择「丢弃后继续导出」在副本中去掉该内容。`
      : '无法导出原生 .fig：文档含有 .fig 无法保留的可编辑内容（矢量画笔、路径文字或重复组）。请保留 .fd 原生文件，先移除该内容后重试，或选择「丢弃后继续导出」在副本中去掉该内容。',
    en: m => m[1]
      ? `Cannot export native .fig: layer ${m[1]} contains editable content (vector brush, path text or repeat group) that .fig cannot preserve. Keep the native .fd file, remove that content and try again, or choose “Discard and continue exporting” to drop it from the copy.`
      : 'Cannot export native .fig: the document contains editable content (vector brush, path text or repeat group) that .fig cannot preserve. Keep the native .fd file, remove that content and try again, or choose “Discard and continue exporting” to drop it from the copy.',
  },
  {
    match: /FIG export cannot preserve whiteboard(?: ([A-Za-z0-9_-]+))? content/,
    zh: m => `无法导出原生 .fig：文档包含白板内容${m[1] ? `（${m[1]}）` : ''}，而 .fig 无法保留便签、代码块、表格或白板图形。请保留 .fd 原生文件，或选择「丢弃后继续导出」把这些白板内容从副本中去掉。`,
    en: m => `Cannot export native .fig: the document contains whiteboard content${m[1] ? ` (${m[1]})` : ''}, and .fig cannot preserve sticky notes, code blocks, tables, or whiteboard shapes. Keep the native .fd file, or choose “Discard and continue exporting” to drop that whiteboard content from the copy.`,
  },
  {
    match: /FIG export cannot preserve (?:editable cut corner styles|editable Sketch gradient interpolation|Sketch corner settings)/,
    zh: () => '无法导出原生 .fig：文档里有 .fig 无法保留的 Sketch 样式细节（切角样式、渐变插值或圆角设置）。请保留 .fd 原生文件，或选择「丢弃后继续导出」按标准 .fig 渐变与圆角样式继续导出。',
    en: () => 'Cannot export native .fig: the document carries Sketch style details (cut corners, gradient interpolation or corner settings) that .fig cannot preserve. Keep the native .fd file, or choose “Discard and continue exporting” to continue with standard .fig gradients and corner styles.',
  },
  {
    match: /FIG export cannot preserve (?:this )?progressive blur/,
    zh: () => '无法导出原生 .fig：文档里有 .fig 无法保留的渐进模糊（progressive blur）效果。请保留 .fd 原生文件，或选择「丢弃后继续导出」把该模糊设置降级为普通模糊。',
    en: () => 'Cannot export native .fig: the document uses a progressive blur effect that .fig cannot preserve. Keep the native .fd file, or choose “Discard and continue exporting” to downgrade it to a regular blur in the copy.',
  },
  {
    match: /FIG export cannot preserve (?:start\/end markers|two markers|a vector network with every fill face cleared)/,
    zh: () => '无法导出原生 .fig：文档里的矢量描边标记或矢量网格无法写入 .fig（例如分支或闭合路径的端点标记、圆形/方形线帽或所有填充面已清空）。请保留 .fd 原生文件，或调整这些矢量属性后重试。',
    en: () => 'Cannot export native .fig: vector stroke markers or network faces in this document cannot be written to .fig (for example start/end markers on a branched or closed path, round/square caps, or a network with every fill face cleared). Keep the native .fd file, or adjust those vector properties and try again.',
  },
  {
    match: /FIG export cannot preserve (?:prototype (?:expression|action|easing|transition)|prototype guard: .+|this prototype end action|this key(?: trigger without a key)?|a key trigger without a key|[a-z][a-z0-9-]* (?:trigger|prototype (?:action|easing|transition)))/,
    zh: () => '无法导出原生 .fig：文档里的原型交互包含 .fig 无法写入的动作、缓动、触发条件或表达式。请保留 .fd 原生文件，简化该原型交互后重试，或选择「丢弃后继续导出」在兼容副本中去掉这些原型设置。',
    en: () => 'Cannot export native .fig: a prototype interaction uses an action, easing, trigger or expression that .fig cannot write. Keep the native .fd file, simplify that prototype interaction and try again, or choose “Discard and continue exporting” to drop those prototype settings from the compatibility copy.',
  },
  {
    match: /FIG export cannot preserve (?:a video paint|gradient spreadMethod)/,
    zh: () => '无法导出原生 .fig：文档里有 .fig 无法保留的渐变或视频填充设置。请保留 .fd 原生文件，或选择「丢弃后继续导出」丢弃该视频填充/重置渐变展开方式。',
    en: () => 'Cannot export native .fig: the document has a gradient or video paint setting that .fig cannot preserve. Keep the native .fd file, or choose “Discard and continue exporting” to drop the video fill or reset the gradient spread mode.',
  },
  {
    match: /FIG export cannot preserve (?:disabled tile settings|a custom tile size, offset or image placement|a custom pattern tile size or offset|a dynamic pattern paint without a source layer|a dynamic pattern whose source layer is missing|style reference .+|shared style kind .+|variable scope .+|missing shared style `[^`]+`|color variable `[^`]+`|shared style id `[^`]+`|stroke geometry on layer .+|stroke geometry on shared style `[^`]+`)/,
    zh: () => '无法导出原生 .fig：文档里有 .fig 无法保留的图案、变量或共享样式设置。请保留 .fd 原生文件，或选择「丢弃后继续导出」去掉对应的样式/变量/图案设置。',
    en: () => 'Cannot export native .fig: the document has pattern, variable or shared-style settings that .fig cannot preserve. Keep the native .fd file, or choose “Discard and continue exporting” to drop those settings from the copy.',
  },
  {
    match: /FIG export cannot preserve (?:paint|effect|fill|stroke|text) style/,
    zh: () => '无法导出原生 .fig：文档里的共享样式（填充、描边、效果或文字样式）无法完整写入 .fig。请保留 .fd 原生文件，或选择「丢弃后继续导出」解除对应的共享样式引用。',
    en: () => 'Cannot export native .fig: a shared style (fill, stroke, effect or text style) cannot be fully written to .fig. Keep the native .fd file, or choose “Discard and continue exporting” to detach that shared-style reference in the copy.',
  },
  {
    match: /FIG export cannot preserve (.+?) (paint|effect)/,
    zh: m => `无法导出原生 .fig：文档里有 .fig 不支持的${m[2] === 'effect' ? '效果' : '填充'}（${m[1]}）。请保留 .fd 原生文件，或选择「丢弃后继续导出」把该${m[2] === 'effect' ? '效果' : '填充'}从副本中去掉。`,
    en: m => `Cannot export native .fig: the document uses a ${m[1]} ${m[2]}, which .fig cannot preserve. Keep the native .fd file, or choose “Discard and continue exporting” to drop that ${m[2]} from the copy.`,
  },
  {
    match: /FIG cannot locate component override/,
    zh: () => '无法导出原生 .fig：某个组件实例的覆盖指向主组件中不存在的图层。请保留 .fd 原生文件，或选择「丢弃后继续导出」把无法定位的覆盖从副本中去掉。',
    en: () => 'Cannot export native .fig: a component instance has an override that points to a layer missing from its main component. Keep the native .fd file, or choose “Discard and continue exporting” to drop the unresolvable override from the copy.',
  },
  {
    match: /FIG cannot (?:preserve|locate) component override (.+)\.?$/,
    zh: m => `无法导出原生 .fig：组件实例的覆盖内容（${m[1].replace(/\.$/, '')}）无法保留。请保留 .fd 原生文件，移除该实例覆盖后重试，或选择「丢弃后继续导出」把无法保留的覆盖样式从副本中去掉。`,
    en: m => `Cannot export native .fig: a component instance override (${m[1].replace(/\.$/, '')}) cannot be preserved. Keep the native .fd file, remove that instance override and try again, or choose “Discard and continue exporting” to drop the unrepresentable override style from the copy.`,
  },
  {
    match: /FIG page references content outside its scope: Missing main component/,
    zh: () => '无法把当前页单独导出为原生 .fig：这一页的实例引用了其他页面上的主组件。请改为导出整个文档，或先把主组件放到同一页。',
    en: () => 'Cannot export this page alone as native .fig: instances on it reference main components that live on another page. Export the whole document instead, or move the main components onto this page.',
  },
  {
    match: /FIG page references content outside its scope: (.+)/,
    zh: m => `无法把当前页单独导出为原生 .fig：页面引用了范围外的内容（${m[1].replace(/[;.]$/, '')}）。请改为导出整个文档，或调整引用后重试。`,
    en: m => `Cannot export this page alone as native .fig: the page references content outside its scope (${m[1].replace(/[;.]$/, '')}). Export the whole document instead, or adjust the reference and try again.`,
  },
  {
    match: /FIG schema cannot encode ([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)/,
    zh: m => `无法导出原生 .fig：编码器无法写入 ${m[1]} 的 ${m[2]} 字段。请保留 .fd 原生文件。`,
    en: m => `Cannot export native .fig: the encoder cannot write field ${m[2]} of ${m[1]}. Keep the native .fd file.`,
  },
  {
    match: /FIG (?:export )?page missing|FIG export page missing/,
    zh: () => '无法导出原生 .fig：要导出的页面已经不存在。请重新选择页面后再导出。',
    en: () => 'Cannot export native .fig: the page to export no longer exists. Select the page again and export.',
  },
  {
    match: /FIG (?:image export requires a base64 image data URL|image paint needs embedded image data)|singular FIG crop transform/,
    zh: () => '无法导出原生 .fig：文档里的图片数据或裁剪变换无法写入 .fig。请保留 .fd 原生文件，或重新置入图片后再试。',
    en: () => 'Cannot export native .fig: image data or a crop transform in this document cannot be written to .fig. Keep the native .fd file, or place the image again and retry.',
  },
  {
    match: /FIG export vertex styles do not cover the network/,
    zh: () => '无法导出原生 .fig：矢量网格的顶点样式与网格范围不一致。请保留 .fd 原生文件，或重建该矢量后重试。',
    en: () => 'Cannot export native .fig: the vector network’s vertex styles do not cover the network. Keep the native .fd file, or rebuild that vector and retry.',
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

const CATCH_ALL_REFUSALS: readonly RefusalText[] = [
  {
    match: /FIG export cannot preserve (.+)/,
    zh: m => `无法导出原生 .fig：文档包含 .fig 无法保留的内容（${m[1].replace(/[;.]$/, '')}）。请保留 .fd 原生文件，或先移除该内容后重试；若界面提供「丢弃后继续导出」，也可在兼容副本中去掉该内容。`,
    en: m => `Cannot export native .fig: the document contains ${m[1].replace(/[;.]$/, '')}, which .fig cannot preserve. Keep the native .fd file, or remove that content and try again; when offered, choose “Discard and continue exporting” to drop it from the compatibility copy.`,
  },
  {
    match: /FIG cannot preserve (.+)/,
    zh: m => `无法导出原生 .fig：文档包含 .fig 无法保留的内容（${m[1].replace(/[;.]$/, '')}）。请保留 .fd 原生文件，或先移除该内容后重试；若界面提供「丢弃后继续导出」，也可在兼容副本中去掉该内容。`,
    en: m => `Cannot export native .fig: the document contains ${m[1].replace(/[;.]$/, '')}, which .fig cannot preserve. Keep the native .fd file, or remove that content and try again; when offered, choose “Discard and continue exporting” to drop it from the compatibility copy.`,
  },
]

const DISCARDABLE: readonly RegExp[] = [
  /FIG export cannot preserve explicit Display P3 compositing space/,
  /FIG export cannot preserve (?:motion-blur|zoom-blur) effect/,
  /FIG export cannot preserve color-controls effect/,
  /FIG export cannot preserve set-visibility prototype action/,
  /FIG export cannot preserve a painted or hidden Sketch outline mask/,
  /FIG export cannot preserve Sketch Ignore Underlying Mask/,
  /FIG export cannot preserve editable Sketch Fade/,
  /FIG export cannot preserve editable Sketch Data bindings or datasets/,
  /FIG export cannot preserve (?:editable cut corner styles|editable Sketch gradient interpolation|Sketch corner settings)/,
  /FIG export cannot preserve (?:a video paint|gradient spreadMethod)/,
  /FIG export cannot preserve (?:disabled tile settings|a custom tile size, offset or image placement|a custom pattern tile size or offset|a dynamic pattern paint without a source layer|a dynamic pattern whose source layer is missing)/,
  /FIG export cannot preserve .+ (?:paint|effect)$/,
  /FIG export cannot preserve (?:this )?progressive blur/,
  /FIG cannot locate component override/,
  /FIG cannot (?:preserve|locate) component override .+\.?$/,
  /FIG export cannot preserve populated slot contents/,
  /FIG export cannot preserve editable connectors?/,
  /FIG export cannot preserve (?:editable vector brush|path text|repeat group)/,
  /FIG export cannot preserve whiteboard(?: [A-Za-z0-9_-]+)? content/,
  /FIG export cannot preserve (?:this |[a-z][a-z0-9-]* )?prototype (?:action|easing|transition)/,
  /FIG export cannot preserve (?:[a-z][a-z0-9-]* )?(?:overlay|easing) (?:prototype )?(?:action|position|settings|transition)/,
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
  return firstRefusalText(REFUSALS, text, locale) ?? firstRefusalText(CATCH_ALL_REFUSALS, text, locale)
}

function firstRefusalText(entries: readonly RefusalText[], text: string, locale: InterfaceLocale): string | undefined {
  for (const entry of entries) {
    const match = entry.match.exec(text)
    if (match) return (locale === 'en' ? entry.en : entry.zh)(match)
  }
  return undefined
}

/** Once a `.fig` compatibility export has run, show its actual blocker without
 * telling the user to click “Discard and continue exporting” again. */
export function figCompatibilityFailure(error: unknown, locale: InterfaceLocale): string {
  const raw = errorText(error)
  const localized = figExportFailureText(error, locale)
  const stripped = localized
    ?.replace(/，或选择「丢弃后继续导出」[^。]*。$/, '。')
    .replace(/；也可以选择「丢弃后继续导出」[^。]*。$/, '。')
    .replace(/；若界面提供「丢弃后继续导出」[^。]*。$/, '。')
    .replace(/, or choose “Discard and continue exporting”[^.]*\.$/, '.')
    .replace(/; you can also choose “Discard and continue exporting”[^.]*\.$/, '.')
    .replace(/; when offered, choose “Discard and continue exporting”[^.]*\.$/, '.')
  const missingPath = /FIG cannot locate component override\s+([^\s.;]+(?:\s+[^\s.;]+)*)\.?$/i.exec(raw.trim())?.[1]?.trim()
  const boundedPath = missingPath ? missingPath.slice(0, 128) : undefined
  const detail = boundedPath && stripped && !stripped.includes(boundedPath)
    ? stripped.replace(/[。.]$/, bilingual(locale, `（覆盖路径：${boundedPath}）。`, ` (override path: ${boundedPath}).`))
    : stripped
  const reason = detail ?? figExportFailureNotice(error, locale)
  return bilingual(locale, '兼容副本导出失败，源文档未修改。', 'The compatibility copy failed. Your document is unchanged. ') + reason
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
