import { translateSketchKernelDiagnostic } from './sketch-import-warning-catalog'
import type { InterfaceLocale } from './interface-preference'

/** Kernel refusal (interop_resources.rs) when two embedded fonts share one Sketch PostScript name.
 * Older builds and wrappers may use single quotes, backticks, or plain quotes around the name. */
const FONT_CONFLICT = /Conflicting embedded fonts share Sketch PostScript name\s+(?:`([^`]+)`|'([^']+)'|"([^"]+)"|“([^”]+)”|「([^」]+)」|([^\s，。；]+))/i

/** Kernel refusals a Sketch compatibility export can return. Each entry matches
 * one refusal so an unrelated failure keeps its existing handling. */
const ENTRIES: readonly { match: RegExp; zh: (m: RegExpExecArray) => string; en: (m: RegExpExecArray) => string }[] = [
  {
    match: /Sketch rounded oval export requires an explicit vector conversion/,
    zh: () => '无法导出 Sketch：这个椭圆带有圆角，而 Sketch 的原生椭圆没有圆角。请先把它转换为矢量路径，或保留 .fd 原生文件；也可以选择「烘焙为矢量并继续导出」。',
    en: () => 'Cannot export Sketch: this oval carries a corner radius and a native Sketch oval has none. Convert it to a vector path first, or keep the native .fd file; you can also choose “Bake to vectors and continue exporting”.',
  },
  {
    match: /Sketch parametric arc export requires an explicit vector conversion/,
    zh: () => '无法导出 Sketch：这个图层带有参数圆弧，Sketch 无法无损表示。请先把它转换为矢量路径，或保留 .fd 原生文件；也可以选择「烘焙为矢量并继续导出」。',
    en: () => 'Cannot export Sketch: this layer carries a parametric arc that Sketch cannot represent losslessly. Convert it to a vector path first, or keep the native .fd file; you can also choose “Bake to vectors and continue exporting”.',
  },
  {
    match: /Sketch cannot preserve image transform\/adjust/,
    zh: () => '无法导出 Sketch：这张图片带有调整或变换，Sketch 无法无损保留。请保存 .fd 原生文件，或改用“保留外观并导出”。',
    en: () => 'Cannot export Sketch: this image carries adjustments or a transform that Sketch cannot keep losslessly. Save the native .fd file, or use “Preserve Appearance and Export”.',
  },
  {
    match: /Sketch cannot preserve independent fill and stroke paths on layer `([^`]+)`/,
    zh: m => `无法导出 Sketch：图层 ${m[1]} 的填充路径和描边路径互相独立，Sketch 只能保存一条可编辑路径。请保留 .fd 原生文件；也可以选择「烘焙为矢量并继续导出」。`,
    en: m => `Cannot export Sketch: layer ${m[1]} has independent fill and stroke paths and Sketch keeps only one editable path. Keep the native .fd file; you can also choose “Bake to vectors and continue exporting”.`,
  },
  {
    match: /Sketch export cannot represent scaled or sheared affine placement on layer `([^`]+)`/,
    zh: m => `无法导出 Sketch：图层 ${m[1]} 的放置带有缩放或斜切，Sketch 只能保存刚性放置。请使用原生 .fd 文档；也可以选择「烘焙为矢量并继续导出」。`,
    en: m => `Cannot export Sketch: layer ${m[1]} uses a scaled or sheared placement and Sketch only keeps rigid placement. Use the native .fd document; you can also choose “Bake to vectors and continue exporting”.`,
  },
  {
    match: /Sketch export cannot preserve the prototype reference to variable `([^`]+)`/,
    zh: m => `无法导出 Sketch：原型引用了变量 ${m[1]}，但文档里找不到这个变量，或它的取值引用了 Sketch 无法原样带走的原生色板变量。请保存 .fd 或 .fig 原生文档，或先移除该变量引用。`,
    en: m => `Cannot export Sketch: the prototype references variable ${m[1]}, but the document has no such variable, or its value aliases a native colour-swatch variable a Sketch archive re-derives under another key. Save the native .fd or .fig document, or remove the variable reference first.`,
  },
  {
    match: /Sketch export cannot preserve (?:the prototype variable-mode reference to collection `([^`]+)`|a prototype variable reference)/,
    zh: m => `无法导出 Sketch：原型的变量模式引用了变量集合${m[1] ? ` ${m[1]}` : ''}，而文档里没有这个集合。请保存 .fd 或 .fig 原生文档，或先移除该模式引用。`,
    en: m => `Cannot export Sketch: the prototype variable-mode reference names variable collection${m[1] ? ` ${m[1]}` : ''}, which the document does not define. Save the native .fd or .fig document, or remove the mode reference first.`,
  },
  {
    match: /Sketch export cannot preserve more than (\d+) prototype-referenced variables/,
    zh: m => `无法导出 Sketch：原型引用的变量超过 ${m[1]} 个上限。请保存 .fd 或 .fig 原生文档，或先减少变量引用。`,
    en: m => `Cannot export Sketch: the prototype references more than ${m[1]} variables. Save the native .fd or .fig document, or reduce the variable references first.`,
  },
]

/** Refusals the explicit vector-baking Sketch export resolves by converting the
 * named geometry into editable vectors. Every other refusal has no continue path. */
const BAKEABLE: readonly RegExp[] = [
  /Sketch rounded oval export requires an explicit vector conversion/,
  /Sketch parametric arc export requires an explicit vector conversion/,
  /Sketch cannot preserve independent fill and stroke paths on layer `[^`]+`/,
  /Sketch export cannot represent scaled or sheared affine placement on layer `[^`]+`/,
]

/** True when the caller may offer “bake to vectors and continue exporting” for
 * this refusal. The default export keeps refusing; the baked copy is explicit. */
export function sketchExportBakeableRefusal(error: unknown): boolean {
  const text = errorText(error)
  return BAKEABLE.some(entry => entry.test(text))
}

/** Per-layer lossy notices the Sketch encoder recorded, in the same
 * `Sketch: <note>` form re-import warnings use. */
const NOTICES: readonly { match: RegExp; zh: () => string; en: () => string }[] = [
  {
    match: /fill-diamond->radial/,
    zh: () => '菱形渐变已近似为径向渐变：Sketch 只支持线性、径向和角度渐变。',
    en: () => 'A diamond gradient was approximated as a radial gradient: Sketch supports only linear, radial and angular gradients.',
  },
  {
    match: /network-topology-flattened-to-ring/,
    zh: () => '带分支的矢量网络在 Sketch 兼容副本中已展平为单环，可能新增错误的轮廓、填充或改变外观；请保留原始 .fd / 源文档。',
    en: () => 'A branched vector network was flattened to a single ring in the Sketch compatibility copy; it may add wrong outlines or fills or change the appearance. Keep the original .fd/source document.',
  },
]

/** Keep unknown encoder tokens out of user-visible notifications. */
export function sketchExportNoticeText(notice: string, locale: InterfaceLocale): string {
  for (const entry of NOTICES) {
    if (entry.match.test(notice)) return locale === 'en' ? entry.en() : entry.zh()
  }
  return translateSketchKernelDiagnostic(notice, locale) ??
    (locale === 'en' ? 'Some features were approximated in the Sketch copy.' : 'Sketch 副本中有些内容已近似处理。')
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : String(error ?? '')
}

/** The conflicting PostScript name, or undefined when the failure is not a lossless font conflict. */
export function sketchFontConflict(error: unknown): string | undefined {
  const match = FONT_CONFLICT.exec(errorText(error))
  const name = match?.slice(1).find(Boolean)?.replace(/[.,;:'"`”」。；]+$/u, '').trim()
  return name || undefined
}

/** Localized zh-CN/en explanation for a Sketch compatibility export failure.
 * Returns undefined for other error kinds so callers keep their existing handling. */
export function sketchExportFailureText(error: unknown, locale: InterfaceLocale): string | undefined {
  const name = sketchFontConflict(error)
  if (name) {
    return locale === 'en'
      ? `Cannot export Sketch: two embedded fonts share the PostScript name “${name}” and cannot be distinguished losslessly. Unify or remove the duplicate embedded font, then export again.`
      : `无法导出 Sketch：文档内嵌的两个字体共用 PostScript 名称「${name}」，无法无损区分。请先统一或移除重复的内嵌字体后再导出。`
  }
  const text = errorText(error)
  for (const entry of ENTRIES) {
    const match = entry.match.exec(text)
    if (match) return (locale === 'en' ? entry.en : entry.zh)(match)
  }
  return undefined
}
