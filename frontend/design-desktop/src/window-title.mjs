const STUDIO_TITLES = Object.freeze({
  'zh-CN': 'Futureox Design · 设计工作室',
  en: 'Futureox Design · Design Studio',
})

export function sanitizeWindowDocumentTitle(value) {
  if (typeof value !== 'string') throw new TypeError('Window title must be a string')
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200)
}

export function formatDesktopWindowTitle(locale, documentTitle = '') {
  const base = STUDIO_TITLES[locale] ?? STUDIO_TITLES['zh-CN']
  return documentTitle ? `${documentTitle} — ${base}` : base
}
