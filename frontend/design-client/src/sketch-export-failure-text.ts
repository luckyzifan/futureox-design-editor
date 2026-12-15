import type { InterfaceLocale } from './interface-preference'

/** Kernel refusal (interop_resources.rs) when two embedded fonts share one Sketch PostScript name.
 * Older builds and wrappers may use single quotes, backticks, or plain quotes around the name. */
const FONT_CONFLICT = /Conflicting embedded fonts share Sketch PostScript name\s+(?:`([^`]+)`|'([^']+)'|"([^"]+)"|“([^”]+)”|「([^」]+)」|([^\s，。；]+))/i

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
  if (!name) return undefined
  return locale === 'en'
    ? `Cannot export Sketch: two embedded fonts share the PostScript name “${name}” and cannot be distinguished losslessly. Unify or remove the duplicate embedded font, then export again.`
    : `无法导出 Sketch：文档内嵌的两个字体共用 PostScript 名称「${name}」，无法无损区分。请先统一或移除重复的内嵌字体后再导出。`
}
