import type { DesignDocument, Page } from './model'

/** Page names a local components page may already use. Sketch 2026.4 keeps
 * older documents on `Components`, `Symbols`, or the localized zh-CN equivalents
 * (including the legacy paste target). Library-managed and auxiliary pages never qualify. */
export const COMPONENT_PAGE_NAMES = ['Components', 'Symbols', '组件', '组件资源'] as const

export function isComponentPageName(name: string): boolean {
  return (COMPONENT_PAGE_NAMES as readonly string[]).includes(name)
}

/** Find a user-visible local components page without touching library pages,
 * auxiliary Sketch pages or hidden Figma internal pages. */
export function findComponentPage(doc: DesignDocument, exclude?: ReadonlySet<string>): Page | undefined {
  const hidden = new Set(exclude)
  for (const library of Object.values(doc.designSystem?.libraries ?? {}))
    if (library.pageId) hidden.add(library.pageId)
  const auxiliary = doc.designSystem?.sketchContainers?.sketchAuxiliaryPages
  if (auxiliary && typeof auxiliary === 'object' && !Array.isArray(auxiliary))
    for (const id of Object.keys(auxiliary)) hidden.add(id)
  const figDoc = doc.designSystem?.sketchContainers?.figDocument as { internalPages?: string[] } | undefined
  if (Array.isArray(figDoc?.internalPages)) for (const id of figDoc.internalPages) hidden.add(id)
  return doc.pages.find(page => !hidden.has(page.id) && isComponentPageName(page.name))
}

/** New components page label: Sketch follows the interface locale while the
 * shared Figma import keeps its established zh-CN component-assets page name. */
export function newComponentPageName(locale: 'zh-CN' | 'en', uiMode: 'figma' | 'sketch'): string {
  const en = locale === 'en'
  if (uiMode === 'sketch') return en ? 'Components' : '组件'
  return en ? 'Components' : '组件资源'
}
