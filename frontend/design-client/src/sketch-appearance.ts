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

// Screen-only background for pages with no authored color. Project all
// uncolored pages once per (doc, color) so switching pages in Sketch mode
// preserves a single projected DesignDocument identity, keeps PageResidencyCache
// intact, and avoids full-document patch re-validation on every page switch.
// No authored paint, image, explicit page color or exported pixel is inverted.
const source = new WeakMap<DesignDocument, DesignDocument>()
const backgrounds = new WeakMap<DesignDocument, { color: string; view: DesignDocument }>()
const projectedPages = new WeakMap<DesignDocument['pages'], { color: string; meta: unknown; pages: DesignDocument['pages']; changed: boolean }>()
export function paperDocument(doc: DesignDocument, _pageId: string, color?: string) {
  if (!color) return doc
  // Cancel/undo and multi-page switches can reuse the exact projected identity.
  const cached = backgrounds.get(doc)
  if (cached?.color === color) return cached.view
  const pageMeta = doc.designSystem?.sketchContainers?.sketchPageMetadata
  let priorPages = projectedPages.get(doc.pages)
  if (!priorPages || priorPages.color !== color || priorPages.meta !== pageMeta) {
    let changed = false
    const pages = doc.pages.map(p => {
      if (sketchPageColor(doc, p).enabled || p.background === color) return p
      changed = true
      return { ...p, background: color }
    })
    priorPages = { color, meta: pageMeta, pages: changed ? pages : doc.pages, changed }
    projectedPages.set(doc.pages, priorPages)
  }
  if (!priorPages.changed) return doc
  // A node-only edit is still incremental after projection. Reusing the
  // immutable page table avoids sending a page replacement to the renderer
  // and rebuilding its scene index for every new transform.
  const projected = { ...doc, pages: priorPages.pages }
  backgrounds.set(doc, { color, view: projected })
  source.set(projected, doc)
  registerPaperPageProjection(projected, doc, priorPages.pages, color)
  return projected
}
export function authoredPageDocument(doc: DesignDocument) {
  return source.get(doc) ?? doc
}
