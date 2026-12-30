import type { DesignDocument, Page } from './model'
import { hasControlCharacters } from './shared/text'

/** Inert Figma file receipt. It round-trips through save/open and does not execute variables. */
export type FigDocumentReceipt = {
  source: 'figma'
  sketchAnalyticPng?: true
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

/** Hidden/system-owned pages backing installed external component libraries,
 * Figma internal-only canvases, read-only pages, or Sketch auxiliary containers (#7296). */
export function protectedPageIds(doc: DesignDocument): Set<string> {
  const hidden = new Set(internalPageIds(doc))
  const directInternal = (doc as { internalPages?: unknown }).internalPages
  if (Array.isArray(directInternal)) {
    for (const id of directInternal) {
      if (typeof id === 'string') hidden.add(id)
    }
  }
  for (const page of doc.pages) {
    const meta = page as { internalOnly?: unknown; readOnly?: unknown; externalLibrary?: unknown }
    if (meta.internalOnly === true || meta.readOnly === true || meta.externalLibrary === true) {
      hidden.add(page.id)
    }
  }
  for (const library of Object.values(doc.designSystem?.libraries || {}))
    if (library.pageId) hidden.add(library.pageId)
  const auxiliary = doc.designSystem?.sketchContainers?.sketchAuxiliaryPages
  if (auxiliary && typeof auxiliary === 'object' && !Array.isArray(auxiliary))
    for (const id of Object.keys(auxiliary)) hidden.add(id)
  return hidden
}

export function isProtectedPage(doc: DesignDocument, pageId: string): boolean {
  return protectedPageIds(doc).has(pageId)
}

/** Pages a person can switch to. Hidden Figma canvases and installed-library
 * master pages stay in the file so components remain reachable, but they do
 * not clutter the page list (#2623). */
export function userPages(doc: DesignDocument): Page[] {
  const hidden = protectedPageIds(doc)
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

/** Visible pages that are real, activatable canvases. Dividers remain in
 * `userPages` so the page list can draw them, but never count as pages. */
export function realPages(doc: DesignDocument): Page[] {
  const visible = userPages(doc).filter(page => !pageDivider(page))
  return visible.length ? visible : doc.pages.filter(page => !pageDivider(page))
}

/** True when the id names an existing page that is not a divider rule. */
export function canActivatePage(doc: DesignDocument, pageId: string): boolean {
  const page = doc.pages.find(item => item.id === pageId)
  return !!page && !pageDivider(page)
}

/** First real page, falling back to the first page only for legacy documents
 * that contain nothing but divider rows. */
export function firstRealPageId(doc: DesignDocument): string {
  return (realPages(doc)[0] ?? doc.pages[0]).id
}

/** Page ordinal for "Page N" names: divider rules do not consume a number. */
export function pageCountWithoutDividers(doc: DesignDocument): number {
  return doc.pages.reduce((count, page) => count + (pageDivider(page) ? 0 : 1), 0)
}

/** Figma keeps at least one real page. Hidden/protected canvases (external
 * component libraries, Figma internal pages, Sketch auxiliary pages) cannot be
 * deleted via page commands; divider rules remain removable while a real user
 * page stays (#7296). */
export function canDeletePage(doc: DesignDocument, pageId: string): boolean {
  const target = doc.pages.find(page => page.id === pageId)
  if (!target || doc.pages.length <= 1 || isProtectedPage(doc, pageId)) return false
  const visible = userPages(doc)
  return visible.some(page => page.id !== pageId && !pageDivider(page))
}

/** Renaming an empty page to a divider name (`---`) is only valid when at least
 * one other real page remains so the document never ends up with zero selectable pages. */
export function canRenamePageTo(doc: DesignDocument, pageId: string, nextName: string): boolean {
  const trimmed = nextName.trim()
  if (!trimmed || hasControlCharacters(trimmed)) return false
  const target = doc.pages.find(page => page.id === pageId)
  if (!target) return false
  if (!pageDivider({ ...target, name: trimmed })) return true
  return realPages(doc).some(page => page.id !== pageId)
}
