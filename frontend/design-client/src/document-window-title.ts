import { useEffect } from 'react'
import type { DesktopBridge } from './desktop'
import type { InterfaceLocale } from './interface-preference'

const STUDIO_TITLE: Readonly<Record<InterfaceLocale, string>> = Object.freeze({
  'zh-CN': 'Futureox Design · 设计工作室',
  en: 'Futureox Design · Design Studio',
})

export function sanitizeDocumentTitle(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200)
}

export function formatDocumentWindowTitle(documentName: string, locale: InterfaceLocale): string {
  const base = STUDIO_TITLE[locale]
  const clean = sanitizeDocumentTitle(documentName)
  return clean ? `${clean} — ${base}` : base
}

export function useDocumentWindowTitle(
  locale: InterfaceLocale,
  documentName: string,
  desktop: DesktopBridge | undefined,
  enabled = true,
) {
  const clean = sanitizeDocumentTitle(documentName)
  useEffect(() => {
    if (!enabled) return
    document.documentElement.lang = locale
    document.title = formatDocumentWindowTitle(clean, locale)
    void desktop?.setWindowTitle?.(clean)?.catch?.(() => undefined)
  }, [enabled, locale, clean, desktop])
}
