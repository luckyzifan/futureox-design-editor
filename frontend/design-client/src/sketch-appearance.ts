import { useSyncExternalStore } from 'react'
import type { DesignDocument } from './model'
import { useInterfacePreferences } from './interface-preference'
import { registerPaperPageProjection } from './paper-page-projection'
import { sketchPageColor } from './sketch-page-color'

const media = () => typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-color-scheme: dark)')
const subscribe = (notify: () => void) => {
  const query = media()
  query?.addEventListener?.('change', notify)
  return () => query?.removeEventListener?.('change', notify)
}
const systemIsDark = () => media()?.matches === true
export function useSketchAppearance() {
  const { sketchAppearance, sketchCanvas, uiMode } = useInterfacePreferences()
  const systemDark = useSyncExternalStore(subscribe, systemIsDark, () => false)
  const dark = sketchAppearance === 'dark' || (sketchAppearance === 'system' && systemDark)
  const figmaDark = uiMode === 'figma' && dark
  const sketchDark = uiMode === 'sketch' && dark
  const paper = uiMode === 'sketch'
    ? (sketchCanvas === 'dark' || (sketchCanvas === 'system' && sketchDark) ? '#121212' : '#f5f5f5')
    : (figmaDark ? '#1e1e1e' : undefined)
  return { dark: sketchDark || figmaDark, sketchDark, figmaDark, paper }
}

// Screen-only background for pages with no authored color. Keep the exact
// immutable source identity for gesture acknowledgements, thumbnails and history.
// No authored paint, image, explicit page color or exported pixel is inverted.
const source = new WeakMap<DesignDocument, DesignDocument>()
const backgrounds = new WeakMap<DesignDocument, { pageId: string; color: string; view: DesignDocument }>()
const projectedPages = new WeakMap<DesignDocument['pages'], { pageId: string; color: string; pages: DesignDocument['pages'] }>()
export function paperDocument(doc: DesignDocument, pageId: string, color?: string) {
  if (!color) return doc
  const page = doc.pages.find(item => item.id === pageId)
  if (!page || sketchPageColor(doc, page).enabled || page.background === color) return doc
  // Cancel/undo can return to exactly the document that was presented
  // before the gesture. Reuse its projected identity for that frame too.
  const cached = backgrounds.get(doc)
  if (cached?.pageId === pageId && cached.color === color) return cached.view
  // A node-only edit is still incremental after projection. Reusing the
  // immutable page table avoids sending a page replacement to the renderer
  // and rebuilding its scene index for every new transform.
  const priorPages = projectedPages.get(doc.pages)
  const pages = priorPages?.pageId === pageId && priorPages.color === color ? priorPages.pages :
    doc.pages.map(p => p === page ? { ...p, background: color } : p)
  projectedPages.set(doc.pages, { pageId, color, pages })
  const projected = { ...doc, pages }
  backgrounds.set(doc, { pageId, color, view: projected })
  source.set(projected, doc)
  registerPaperPageProjection(projected, doc, page, color)
  return projected
}
export function authoredPageDocument(doc: DesignDocument) {
  return source.get(doc) ?? doc
}
