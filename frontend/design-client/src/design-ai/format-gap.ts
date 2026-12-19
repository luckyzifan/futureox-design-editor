import { userPages } from '../fig-document'
import { parseDocumentJson } from '../document-compact-json'
import { import_sketch_json } from '../generated/design-kernel/design_kernel'
import type { DesignDocument } from '../model'
import { exportSketchDocument } from '../automation/sketch'
import { AutomationError } from '../automation/types'
import { base64ToBytes } from '../shared/encoding'
import { sketchExportFailureNotice, sketchExportFailureText } from '../sketch-export-failure-text'
import type { InterfaceLocale } from '../interface-preference'

export type PageOutline = { name: string; frames: string[]; texts: string[] }
export type DesignOutline = { pages: PageOutline[] }
export type DesignGap = { code: 'missing-text' | 'extra-text' | 'missing-frame' | 'page-count'; detail: string }

export function outlineDocument(doc: DesignDocument): DesignOutline {
  return {
    pages: userPages(doc).map(page => {
      const frames: string[] = []
      const texts: string[] = []
      const visit = (id: string) => {
        const node = doc.nodes[id]
        if (!node) return
        if (node.kind === 'frame' || node.kind === 'section') frames.push(node.name)
        if (node.kind === 'text' && node.text.trim()) texts.push(node.text.trim())
        node.children.forEach(visit)
      }
      page.children.forEach(visit)
      return { name: page.name, frames, texts }
    }),
  }
}

export function compareOutlines(current: DesignOutline, reference: DesignOutline, label: string): DesignGap[] {
  const gaps: DesignGap[] = []
  if (current.pages.length !== reference.pages.length) {
    gaps.push({ code: 'page-count', detail: `${label}：当前 ${current.pages.length} 页，参照 ${reference.pages.length} 页` })
  }
  const currentTexts = new Set(current.pages.flatMap(page => page.texts))
  const referenceTexts = new Set(reference.pages.flatMap(page => page.texts))
  for (const text of referenceTexts) if (!currentTexts.has(text)) gaps.push({ code: 'missing-text', detail: `${label} 有「${clip(text)}」，当前页面没有` })
  for (const text of currentTexts) if (!referenceTexts.has(text)) gaps.push({ code: 'extra-text', detail: `当前页面有「${clip(text)}」，${label} 没有` })
  const currentFrames = new Set(current.pages.flatMap(page => page.frames))
  for (const frame of new Set(reference.pages.flatMap(page => page.frames))) {
    if (!currentFrames.has(frame)) gaps.push({ code: 'missing-frame', detail: `${label} 有画板「${clip(frame)}」，当前页面没有` })
  }
  return gaps.slice(0, 40)
}

export async function compareUserFile(current: DesignDocument, file: File): Promise<DesignGap[]> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (/\.fig$/i.test(file.name)) {
    const { importFig } = await import('../import-fig')
    const imported = importFig(bytes, file.name.replace(/\.fig$/i, ''))
    return compareOutlines(outlineDocument(current), outlineDocument(imported.document), file.name)
  }
  if (/\.sketch$/i.test(file.name)) {
    const opened = parseDocumentJson(import_sketch_json(bytes)) as { document: DesignDocument }
    return compareOutlines(outlineDocument(current), outlineDocument(opened.document), file.name)
  }
  throw new Error('请选择 .fig 或 .sketch 文件')
}

/** The kernel refusal the export dialog's catalog matches on. The automation
 * wrapper keeps it in `details.reason`; anything else is returned unchanged. */
const sketchRefusalPrefix: Record<InterfaceLocale, string> = {
  en: 'Sketch round trip was rejected by the real encoder: ',
  'zh-CN': 'Sketch 往返被真实编码器拒绝：',
}

function sketchRefusal(error: unknown): unknown {
  const details = error instanceof AutomationError ? error.details : undefined
  const reason = details && typeof details === 'object' && 'reason' in details ? details.reason : undefined
  return typeof reason === 'string' && reason ? reason : error
}

export function sketchRoundTripGaps(doc: DesignDocument, locale: InterfaceLocale = 'en'): { gaps: DesignGap[]; warnings: string[] } {
  try {
    const exported = exportSketchDocument(doc)
    const bytes = base64ToBytes(exported.base64)
    const opened = parseDocumentJson(import_sketch_json(bytes)) as { document: DesignDocument }
    return {
      gaps: compareOutlines(outlineDocument(doc), outlineDocument(opened.document), 'Sketch 往返'),
      warnings: exported.warnings.map(warning => warning.message),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const refusal = sketchRefusal(error)
    const explanation = sketchExportFailureText(refusal, locale) ?? sketchExportFailureNotice(refusal, locale)
    const refused = sketchRefusalPrefix[locale]
    return { gaps: [{ code: 'missing-frame', detail: `${refused}${explanation}` }], warnings: [message] }
  }
}

function clip(value: string) {
  return value.length > 48 ? `${value.slice(0, 48)}…` : value
}
