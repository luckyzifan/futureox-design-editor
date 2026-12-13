import type { DesignDocument, Page } from './model'

/** Inert Figma file receipt. It round-trips through save/open and does not execute variables. */
export type FigDocumentReceipt = {
  source: 'figma'
  documentId?: string
  colorProfile?: string
  internalPages?: string[]
  notes?: string[]
  variables?: unknown
  unusableDocumentName?: string
}

export function figReceipt(doc: DesignDocument): FigDocumentReceipt | undefined {
  const value = doc.designSystem?.sketchContainers?.figDocument
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as FigDocumentReceipt
}

export function internalPageIds(doc: DesignDocument): string[] {
  const ids = figReceipt(doc)?.internalPages
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && doc.pages.some(page => page.id === id)) : []
}

/** Pages a person can switch to. Hidden Figma canvases and installed-library
 * master pages stay in the file so components remain reachable, but they do
 * not clutter the page list (#2623). */
export function userPages(doc: DesignDocument): Page[] {
  const hidden = new Set(internalPageIds(doc))
  for (const library of Object.values(doc.designSystem?.libraries || {}))
    if (library.pageId) hidden.add(library.pageId)
  const auxiliary = doc.designSystem?.sketchContainers?.sketchAuxiliaryPages
  if (auxiliary && typeof auxiliary === 'object' && !Array.isArray(auxiliary))
    for (const id of Object.keys(auxiliary)) hidden.add(id)
  const visible = doc.pages.filter(page => !hidden.has(page.id))
  return visible.length ? visible : doc.pages
}

/** Figma page dividers use an all-hyphen, all-asterisk, all-en/em-dash or
 * all-space name. A divider is empty by definition; the UI still treats a
 * renamed page as a separator only while it carries such a name. */
export function pageDividerName(name: string): boolean {
  return /^[\s\-–—_*=~·•]+$/.test(name)
}

/** Figma's page separator is an empty page with a divider name (default
 * `---`, also recorded as `isPageDivider` in `.fig`). It is a list rule,
 * never a selectable canvas. */
export function pageDivider(page: Pick<Page, 'name' | 'children'>): boolean {
  return page.children.length === 0 && pageDividerName(page.name)
}

/** Figma keeps at least one page in the page list. A hidden canvas does not count as that page. */
export function canDeletePage(doc: DesignDocument, pageId: string): boolean {
  if (!doc.pages.some(page => page.id === pageId) || doc.pages.length <= 1) return false
  const visible = userPages(doc)
  return !(visible.length === 1 && visible[0].id === pageId)
}
