import type { InterfaceLocale } from './interface-preference'

/** Kernel refusal (interop_resources.rs) when two embedded fonts share one Sketch PostScript name.
 * Older builds and wrappers may use single quotes, backticks, or plain quotes around the name. */
const FONT_CONFLICT = /Conflicting embedded fonts share Sketch PostScript name\s+(?:`([^`]+)`|'([^']+)'|"([^"]+)"|“([^”]+)”|「([^」]+)」|([^\s，。；]+))/i

/** Kernel refusals a Sketch compatibility export can return. Each entry matches
 * one refusal so an unrelated failure keeps its existing handling. */
const ENTRIES: readonly { match: RegExp; zh: (m: RegExpExecArray) => string; en: (m: RegExpExecArray) => string }[] = [
  {
    match: /Sketch rounded oval export requires an explicit vector conversion/,
    zh: () => '无法导出 Sketch：这个椭圆带有圆角，而 Sketch 的原生椭圆没有圆角。请先把它转换为矢量路径，或保留 .fd 原生文件。',
    en: () => 'Cannot export Sketch: this oval carries a corner radius and a native Sketch oval has none. Convert it to a vector path first, or keep the native .fd file.',
  },
  {
    match: /Sketch parametric arc export requires an explicit vector conversion/,
    zh: () => '无法导出 Sketch：这个图层带有参数圆弧，Sketch 无法无损表示。请先把它转换为矢量路径，或保留 .fd 原生文件。',
    en: () => 'Cannot export Sketch: this layer carries a parametric arc that Sketch cannot represent losslessly. Convert it to a vector path first, or keep the native .fd file.',
  },
  {
    match: /Sketch cannot preserve image transform\/adjust/,
    zh: () => '无法导出 Sketch：这张图片带有调整或变换，Sketch 无法无损保留。请保存 .fd 原生文件，或改用“保留外观并导出”。',
    en: () => 'Cannot export Sketch: this image carries adjustments or a transform that Sketch cannot keep losslessly. Save the native .fd file, or use “Preserve Appearance and Export”.',
  },
  {
    match: /Sketch cannot preserve independent fill and stroke paths on layer `([^`]+)`/,
    zh: m => `无法导出 Sketch：图层 ${m[1]} 的填充路径和描边路径互相独立，Sketch 只能保存一条可编辑路径。请保留 .fd 原生文件，或先烘焙几何。`,
    en: m => `Cannot export Sketch: layer ${m[1]} has independent fill and stroke paths and Sketch keeps only one editable path. Keep the native .fd file, or bake the geometry first.`,
  },
  {
    match: /Sketch export cannot represent scaled or sheared affine placement on layer `([^`]+)`/,
    zh: m => `无法导出 Sketch：图层 ${m[1]} 的放置带有缩放或斜切，Sketch 只能保存刚性放置。请使用原生 .fd 文档。`,
    en: m => `Cannot export Sketch: layer ${m[1]} uses a scaled or sheared placement and Sketch only keeps rigid placement. Use the native .fd document.`,
  },
  {
    match: /Sketch export cannot preserve the prototype reference to variable `([^`]+)`/,
    zh: m => `无法导出 Sketch：原型引用了变量 ${m[1]}，而 Sketch 文件只能携带原生颜色色板变量。请保存 .fd 或 .fig 原生文档，或先移除该变量引用。`,
    en: m => `Cannot export Sketch: the prototype references variable ${m[1]}, and a Sketch archive carries only native colour-swatch variables. Save the native .fd or .fig document, or remove the variable reference first.`,
  },
]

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
